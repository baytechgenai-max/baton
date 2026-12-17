#!/bin/sh
# Cuts the README demo clip from a recording made by frontend/e2e/record-clip.mjs.
#
#   sh frontend/e2e/cut-clip.sh <session.webm> <out-dir> <start> <end> [label]
#
# Keeps <start>..<end> of the recording (the seconds in marks.json), sped up just enough to fit in
# MAX seconds (default 14.5; never slowed down), with a small caption in the corner.
# Output: <out-dir>/demo-clip.mp4 (H.264, 1280x720, no audio) and <out-dir>/demo-clip.gif (960 px wide,
# GIF_FPS frames a second, default 10; palette-optimised). Needs ffmpeg with drawtext (Homebrew's has it) and the macOS system font below.
set -eu
IN=$1; OUT=$2; START=$3; END=$4; LABEL=${5:-browser demo}
FFMPEG=${FFMPEG:-ffmpeg}
MAX=${MAX:-14.5}
FONT=${FONT:-/System/Library/Fonts/SFNS.ttf}
GIF_FPS=${GIF_FPS:-10}
mkdir -p "$OUT"
SPEED=$(echo "s=($END - $START) / $MAX; if (s < 1) s = 1; scale=2; s / 1" | bc -l)
case $SPEED in .*) SPEED=0$SPEED ;; esac
if [ "$(echo "$SPEED > 1" | bc)" = 1 ]; then TAG="$LABEL · ${SPEED}x"; else TAG="$LABEL"; fi
"$FFMPEG" -loglevel error -y -i "$IN" -filter_complex "
[0:v]trim=$START:$END,setpts=(PTS-STARTPTS)/$SPEED,fps=25,setsar=1,
  drawtext=fontfile=$FONT:text='$TAG':x=w-text_w-24:y=h-text_h-22:fontsize=18:fontcolor=white:box=1:boxcolor=black@0.6:boxborderw=8,
  format=yuv420p[v]" \
  -map "[v]" -an -c:v libx264 -preset slow -crf 27 -movflags +faststart "$OUT/demo-clip.mp4"
"$FFMPEG" -loglevel error -y -i "$OUT/demo-clip.mp4" -vf \
  "fps=$GIF_FPS,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle" \
  "$OUT/demo-clip.gif"
ls -l "$OUT/demo-clip.mp4" "$OUT/demo-clip.gif"
