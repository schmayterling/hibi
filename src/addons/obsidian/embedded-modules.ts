import type { ParseResult } from '@babel/parser'

type Statement = ParseResult['program']['body'][number]
type Declaration = Extract<
  Statement,
  { type: 'VariableDeclaration' }
>['declarations'][number]
type Member = Extract<
  NonNullable<Declaration['init']>,
  { type: 'MemberExpression' }
>

function member(node: Member, object: string, property: string) {
  return (
    !node.computed &&
    node.object.type === 'Identifier' &&
    node.object.name === object &&
    node.property.type === 'Identifier' &&
    node.property.name === property
  )
}

// Recognize only the adjacent Blob -> URL -> import sequence in a single scope.
function blobImport(statements: Statement[]) {
  let blob: Declaration | undefined
  let url: Declaration | undefined
  for (const statement of statements) {
    if (statement.type !== 'VariableDeclaration') break
    for (const declaration of statement.declarations) {
      const call = url?.init
      const imported = declaration.init
      if (
        blob?.id.type === 'Identifier' &&
        blob.init?.type === 'NewExpression' &&
        blob.init.callee.type === 'Identifier' &&
        blob.init.callee.name === 'Blob' &&
        url?.id.type === 'Identifier' &&
        call?.type === 'CallExpression' &&
        call.callee.type === 'MemberExpression' &&
        member(call.callee, 'URL', 'createObjectURL') &&
        call.arguments.length === 1 &&
        call.arguments[0]?.type === 'Identifier' &&
        call.arguments[0].name === blob.id.name &&
        imported?.type === 'ImportExpression' &&
        !imported.options &&
        imported.source.type === 'Identifier' &&
        imported.source.name === url.id.name
      )
        return { from: imported.start, to: imported.end, blob: blob.id.name }
      blob = url
      url = declaration
    }
  }
  return null
}

// The factories are siblings of the plugin, with no CommonJS or host bindings.
const hidden =
  'module,exports,bridge,global,__filename,__dirname,process,Buffer,activeWindow,activeDocument,setImmediate,clearImmediate'

export function preparePluginModules(
  source: string,
  mode: 'portable' | 'desktop' = 'portable',
): string | Promise<string> {
  if (
    source.length > 1024 * 1024 ||
    !source.includes('createObjectURL') ||
    !source.includes('export default') ||
    !source.includes('import') ||
    source.startsWith('#!')
  )
    return source
  return compileModules(source, mode)
}

async function compileModules(source: string, mode: 'portable' | 'desktop') {
  const { parse } = await import('@babel/parser')
  try {
    const program = parse(source, { sourceType: 'commonjs' }).program
    const factories = new Map<string, string>()
    let footer = ''
    let site: ReturnType<typeof blobImport> = null
    let size = 0
    for (const statement of program.body) {
      if (statement.type === 'FunctionDeclaration') {
        const candidate = blobImport(statement.body.body)
        if (candidate && site) return source
        if (candidate) site = candidate
      }
      if (statement.type !== 'VariableDeclaration') continue
      for (const { init } of statement.declarations) {
        if (
          init?.type === 'TaggedTemplateExpression' &&
          init.tag.type === 'MemberExpression' &&
          member(init.tag, 'String', 'raw') &&
          !init.quasi.expressions.length
        ) {
          const raw = init.quasi.quasis[0]?.value.raw
          if (!raw || raw.length > 4096 || !raw.includes('function require'))
            continue
          const { body } = parse(raw, { sourceType: 'module' }).program
          if (
            footer ||
            body.length !== 2 ||
            body[0]?.type !== 'VariableDeclaration' ||
            body[1]?.type !== 'FunctionDeclaration' ||
            body[1].id?.name !== 'require'
          )
            return source
          const [binding] = body[0].declarations
          if (
            body[0].declarations.length !== 1 ||
            binding?.id.type !== 'Identifier' ||
            binding.init?.type !== 'MemberExpression' ||
            binding.init.computed ||
            binding.init.object.type !== 'Identifier' ||
            binding.init.object.name !== 'window' ||
            binding.init.property.type !== 'Identifier'
          )
            return source
          footer = raw
        }
        if (init?.type !== 'TemplateLiteral' || init.expressions.length)
          continue
        const text = init.quasis[0]?.value.cooked
        if (!text?.startsWith('export default ')) continue
        if (factories.has(text)) continue
        size += text.length
        if (size > 256 * 1024 || factories.size >= 32) return source
        const { body } = parse(text, { sourceType: 'module' }).program
        const first = body[0]
        if (
          first?.type !== 'ExportDefaultDeclaration' ||
          !body.slice(1).every((item) => item.type === 'FunctionDeclaration')
        )
          return source
        const value = first.declaration
        if (
          value.type !== 'ArrayExpression' &&
          value.type !== 'ObjectExpression'
        )
          return source
        if (value.start == null || value.end == null || first.end == null)
          return source
        const expression = text.slice(value.start, value.end)
        const declarations = text.slice(first.end)
        factories.set(
          text,
          `[${JSON.stringify(text)},function(require,${hidden}){
"use strict";
${declarations}
return {default:(${expression})}
}]`,
        )
      }
    }
    if (!site || !factories.size || site.from == null || site.to == null)
      return source
    // A fresh binding cannot shadow plugin identifiers, including Unicode escapes.
    const loader = `__hibi${crypto.randomUUID().replaceAll('-', '')}`
    const parameters =
      mode === 'desktop'
        ? 'exports,require,module,__filename,__dirname'
        : 'module,exports,require'
    const strict = program.directives.some(
      (item) => item.value.value === 'use strict',
    )
    const original =
      source.slice(0, site.from) +
      loader +
      '(' +
      site.blob +
      ')' +
      source.slice(site.to)
    // Only whole, parsed package literals become code. Runtime text is solely a lookup key.
    const prepared = `${strict ? '"use strict";' : ''}
return ((${loader})=>function(${parameters}){
${original}
})(((modules, footer, resolve) => async blob => {
  const text = (await blob.text()).replace(/\\n\\/\\/# sourceURL=[a-zA-Z0-9_.:-]+$/, '')
  require('obsidian')
  const withFooter = footer && text.endsWith(footer)
  const key = withFooter ? text.slice(0, -footer.length) : text
  const factory = modules.get(key)
  if (!factory) throw new TypeError('Unknown packaged module.')
  return factory(withFooter ? resolve() : undefined)
})(new Map([${[...factories.values()].join(',')}]), ${JSON.stringify(footer)}, function(require,${hidden}){
"use strict";
${footer}
return require
})).apply(this,arguments)`
    parse(prepared, { sourceType: 'commonjs' })
    return prepared
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof RangeError)
      return source
    throw error
  }
}
