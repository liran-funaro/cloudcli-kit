#!/bin/bash
# Checks the report's number formats: the page groups thousands, the JSON
# sidecar does not (the launcher reads it back with Number()).
#
#   bash cost/format-check.sh
set -euo pipefail
lib="$(sed -n "/^JQ_LIB='/,/^'/p" "$(dirname "$0")/litellm-cost.sh" | sed '1s/^JQ_LIB=.//;$d')"
got="$(jq -rn "$lib"'[1234567.891 | d2, (0.5 | d2), (999.994 | d2), (12345.6789 | d3), (1000 | k), (42 | k), (1234567.891 | n2)] | join(" ")')"
want='1,234,567.89 0.50 999.99 12,345.679 1,000 42 1234567.89'
[[ $got == "$want" ]] || { printf 'number formats\n  got:  %s\n  want: %s\n' "$got" "$want" >&2; exit 1; }
echo 'cost number formats: all checks passed'
