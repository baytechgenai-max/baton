#!/bin/sh
# Cuts the README demo clip from a recording made by frontend/e2e/record-clip.mjs.
#
#   sh frontend/e2e/cut-clip.sh <session.webm> <out-dir> <start> <end> [label]
#
# Keeps <start>..<end> of the recording (the seconds in marks.json), sped up only if it is longer than
# MAX seconds (default 30: the terminal text is meant to be read, so the clip plays at real pace),
# with a small caption in the corner.
# Output: <out-dir>/demo-clip.mp4 (H.264 at the recording's size, 800x640, no audio) and
# <out-dir>/demo-clip.gif (GIF_WIDTH px wide, default 800 = one pixel per CSS pixel, so the text stays
# readable at the README's width; sampled at GIF_FPS frames a second, default 8, with repeated frames
# merged into one longer frame and no dithering, so a screen that holds still costs one frame). Needs ffmpeg with drawtext (Homebrew's has it) and the macOS system font below.
set -eu
IN=$1; OUT=$2; START=$3; END=$4; LABEL=${5:-browser demo}
FFMPEG=${FFMPEG:-ffmpeg}
MAX=${MAX:-30}
FONT=${FONT:-/System/Library/Fonts/SFNS.ttf}
GIF_FPS=${GIF_FPS:-8}
GIF_WIDTH=${GIF_WIDTH:-800}
FONT_SIZE=${FONT_SIZE:-14}
FINAL_DELAY=${FINAL_DELAY:-250}   # centiseconds on the last frame (the recorder holds the last view ~2.6 s)
mkdir -p "$OUT"
SPEED=$(echo "s=($END - $START) / $MAX; if (s < 1) s = 1; scale=2; s / 1" | bc -l)
case $SPEED in .*) SPEED=0$SPEED ;; esac
if [ "$(echo "$SPEED > 1" | bc)" = 1 ]; then TAG="$LABEL · ${SPEED}x"; else TAG="$LABEL"; fi
"$FFMPEG" -loglevel error -y -i "$IN" -filter_complex "
[0:v]trim=$START:$END,setpts=(PTS-STARTPTS)/$SPEED,fps=25,setsar=1,
  drawtext=fontfile=$FONT:text='$TAG':x=w-text_w-24:y=h-text_h-22:fontsize=$FONT_SIZE:fontcolor=white:box=1:boxcolor=black@0.6:boxborderw=8,
  format=yuv420p[v]" \
  -map "[v]" -an -c:v libx264 -preset slow -crf 27 -movflags +faststart "$OUT/demo-clip.mp4"
"$FFMPEG" -loglevel error -y -i "$OUT/demo-clip.mp4" -vf \
  "fps=$GIF_FPS,scale=$GIF_WIDTH:-1:flags=lanczos,mpdecimate,split[a][b];[a]palettegen=max_colors=128:stats_mode=full[p];[b][p]paletteuse=dither=none:diff_mode=rectangle" \
  -fps_mode vfr -final_delay "$FINAL_DELAY" "$OUT/demo-clip.gif"
ls -l "$OUT/demo-clip.mp4" "$OUT/demo-clip.gif"
