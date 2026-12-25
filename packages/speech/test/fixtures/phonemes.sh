#!/bin/sh
# A stand-in for espeak-ng: the "phonemes" of what it is given are its capitals, after the voice's name.
read -r text
[ "$text" = "stuck" ] && exit 3
printf ' %s:%s\n\n' "$4" "$(printf '%s' "$text" | tr 'a-z' 'A-Z')"
