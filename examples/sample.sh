#!/bin/sh
# Print the URL openx registers for a file.
set -eu
file="${1:?usage: sample.sh <file>}"
openx --no-open "$file"
