#!/bin/bash
# Contact strips of a video: six frames for every second given. Usage: scripts/strips.sh film.mp4 out.jpg 3 4 17.5 …
set -e
film=$1 out=$2; shift 2
dir=$(mktemp -d); trap 'rm -rf "$dir"' EXIT
inputs=(); n=0
for at in "$@"; do
  file="$dir/$(printf %03d $n).jpg"; inputs+=(-i "$file"); n=$((n + 1))
  ffmpeg -v error -y -ss "$at" -t 1 -i "$film" -vf "select='not(mod(n,5))',scale=640:-2:in_color_matrix=bt709:out_color_matrix=bt601:out_range=pc,format=yuvj420p,tile=6x1:padding=4" -frames:v 1 -q:v 3 "$file" &
done
wait
ffmpeg -v error -y "${inputs[@]}" -filter_complex "vstack=$n,scale=2000:-2" -q:v 3 "$out"
