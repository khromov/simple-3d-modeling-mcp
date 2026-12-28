#!/bin/bash
# Puts a small copy of the finished film and its poster on the website: ../docs/trailer.mp4 and trailer.jpg.
set -e
cd "$(dirname "$0")/.."
film=out/sketchpad-3d-trailer.mp4
# The film's paper grain is most of its size, so it is smoothed a little first.
ffmpeg -v error -y -i "$film" -vf "hqdn3d=3:2:4:3" -c:v libx264 -preset slow -crf 26 -profile:v high -pix_fmt yuv420p \
  -color_primaries bt709 -color_trc bt709 -colorspace bt709 -c:a aac -b:a 160k -movflags +faststart ../docs/trailer.mp4 &
ffmpeg -v error -y -ss 6.8 -i "$film" -frames:v 1 -vf "scale=1280:-2:in_color_matrix=bt709:out_color_matrix=bt601:out_range=pc,format=yuvj420p" -q:v 4 ../docs/trailer.jpg &
wait
ls -la ../docs/trailer.*
