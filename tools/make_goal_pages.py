"""Make a shareable page for each goal clip, so a tweet with just the link shows the video.

For every goal in highlights/*.json whose MP4 exists in highlights/clips/, writes:
  goal/<clipId>.html  page with X (Twitter) player-card and Open Graph tags, plus a visible player
  goal/<clipId>.jpg   thumbnail (a frame from the clip)
and once:
  goal/player.html    the bare player X loads inside the tweet (?c=<clipId>)

Usage:
  python3 tools/make_goal_pages.py                    # all clips that don't have a page yet
  python3 tools/make_goal_pages.py --clip <clipId>    # just one
  python3 tools/make_goal_pages.py --force            # rebuild every page (e.g. after changing BASE)
"""
import argparse, glob, html, json, os, re, subprocess

BASE = os.environ.get('GOAL_PAGE_BASE', 'https://legacyhockey.github.io/legacy-hockey-data')
MP4_BASE = 'https://cdn.jsdelivr.net/gh/LegacyHockey/legacy-hockey-data@main/highlights/clips'
SITE_HANDLE = '@Legacy_Hockey'
VIDEO_CREDIT = 'MNHockey.TV'
OUT = 'goal'
UUID = re.compile(r'([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})', re.I)


def clean_name(s):
    return re.sub(r'\s*\(.*?\)\s*', ' ', s or '').strip()


def thumbnail(mp4, jpg):
    """Frame from the middle of the clip, scaled to 1280x720."""
    dur = 0.0
    try:
        dur = float(subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration',
                                    '-of', 'default=nw=1:nk=1', mp4], capture_output=True, text=True).stdout.strip())
    except ValueError:
        pass
    t = max(0.0, dur * 0.5)
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-ss', f'{t:.2f}', '-i', mp4, '-frames:v', '1',
                    '-vf', 'scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2',
                    '-q:v', '4', jpg], check=True)


PLAYER = """<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Legacy.Hockey goal</title>
<style>html,body{margin:0;height:100%;background:#000}video{width:100%;height:100%;object-fit:contain}</style>
</head><body>
<video id="v" controls playsinline preload="metadata"></video>
<script>
var c = (new URLSearchParams(location.search).get('c') || '').replace(/[^0-9a-f-]/gi, '');
var v = document.getElementById('v');
if (c) {
  v.src = '""" + MP4_BASE + """/' + c + '.mp4'; v.poster = c + '.jpg';
  // start as soon as it opens: with sound if allowed, otherwise muted (tap the speaker for sound)
  v.play().catch(function () { v.muted = true; v.play().catch(function () {}); });
}
</script>
</body></html>
"""

PAGE = """<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{title}</title>
<meta name="description" content="{desc}">
<meta property="og:type" content="video.other">
<meta property="og:site_name" content="Legacy.Hockey">
<meta property="og:title" content="{title}">
<meta property="og:description" content="{desc}">
<meta property="og:url" content="{url}">
<meta property="og:image" content="{img}">
<meta property="og:image:width" content="1280">
<meta property="og:image:height" content="720">
<meta property="og:video" content="{mp4}">
<meta property="og:video:secure_url" content="{mp4}">
<meta property="og:video:type" content="video/mp4">
<meta property="og:video:width" content="1280">
<meta property="og:video:height" content="720">
<meta name="twitter:card" content="player">
<meta name="twitter:site" content="{site}">
<meta name="twitter:title" content="{title}">
<meta name="twitter:description" content="{desc}">
<meta name="twitter:image" content="{img}">
<meta name="twitter:player" content="{player}">
<meta name="twitter:player:width" content="1280">
<meta name="twitter:player:height" content="720">
<meta name="twitter:player:stream" content="{mp4}">
<meta name="twitter:player:stream:content_type" content="video/mp4">
<style>
body{{margin:0;background:#0b2a4a;color:#fff;font:16px/1.4 system-ui,-apple-system,sans-serif}}
main{{max-width:960px;margin:0 auto;padding:16px}}
video{{width:100%;background:#000;border-radius:6px}}
h1{{font-size:20px;margin:12px 0 4px}}p{{margin:4px 0;color:#d6e2ef}}a{{color:#fff}}
</style>
</head><body><main>
<video id="v" controls playsinline autoplay muted preload="auto" poster="{img}" src="{mp4}"></video>
<h1>{title}</h1>
<p>{desc}</p>
<p><a href="{box}">Box score on Legacy.Hockey</a></p>
</main>
<script>
// opened from a tweet: start right away; try sound, keep muted if the browser won't allow it
var v = document.getElementById('v'); v.muted = false;
v.play().catch(function () {{ v.muted = true; v.play().catch(function () {{}}); }});
</script>
</body></html>
"""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--clip')
    ap.add_argument('--force', action='store_true')
    args = ap.parse_args()
    os.makedirs(OUT, exist_ok=True)
    with open(f'{OUT}/player.html', 'w') as f:
        f.write(PLAYER)
    made = []
    for path in sorted(glob.glob('highlights/*.json')):
        data = json.load(open(path))
        matchup = data.get('matchup', '')
        away, _, home = matchup.partition(' at ')
        a = h = 0
        for g in data.get('goals', []):
            team = g.get('team', '')
            if home and team.strip().lower() == home.strip().lower():
                h += 1
            else:
                a += 1
            m = UUID.search(str(g.get('clip') or ''))
            if not m:
                continue
            cid = m.group(1).lower()
            if args.clip and cid != args.clip.lower():
                continue
            mp4_file = f'highlights/clips/{cid}.mp4'
            page = f'{OUT}/{cid}.html'
            if not os.path.exists(mp4_file) or (os.path.exists(page) and not args.force):
                continue
            jpg = f'{OUT}/{cid}.jpg'
            if not os.path.exists(jpg) or args.force:
                thumbnail(mp4_file, jpg)
            lead = f'{away} {a}, {home} {h}' if a >= h else f'{home} {h}, {away} {a}'
            title = f"GOAL: {clean_name(g.get('scorer'))} ({team}), {g.get('period', '')} {g.get('time', '')}"
            desc = f'{lead} · 🎥 {VIDEO_CREDIT}'
            with open(page, 'w') as f:
                f.write(PAGE.format(
                    title=html.escape(title), desc=html.escape(desc), site=SITE_HANDLE,
                    url=f'{BASE}/{OUT}/{cid}.html', img=f'{BASE}/{OUT}/{cid}.jpg',
                    mp4=f'{MP4_BASE}/{cid}.mp4', player=f'{BASE}/{OUT}/player.html?c={cid}',
                    box=f"https://legacy.hockey/game/show/{data.get('game', '')}"))
            made.append(f'{page}  {title} · {lead}')
    print('\n'.join(made) or 'nothing new')


if __name__ == '__main__':
    main()
