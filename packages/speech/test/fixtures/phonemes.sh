#!/bin/sh
# A stand-in for espeak-ng: the "phonemes" of what it is given are its capitals, after the voice's name.
read -r text
[ "$text" = "stuck" ] && exit 3
# As espeak-ng marks a word of another language, and one of a variety of it.
[ "$text" = "mixed" ] && { printf ' %s:ONE(en)TWO(bg) (en-gb-x-rp)THREE(bg)\n' "$4"; exit 0; }
printf ' %s:%s\n\n' "$4" "$(printf '%s' "$text" | tr 'a-z' 'A-Z')"
