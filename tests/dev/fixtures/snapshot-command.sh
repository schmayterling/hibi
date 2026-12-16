#!/bin/sh
# Both names run the fixture beside bin, in the same process the harness can stop.
bin=${0%/*}
exec "$bin/node" "$bin/../${0##*/}" "$@"
