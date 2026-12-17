#!/usr/bin/env bash
# Install a reviewed copy in ~/apps/novaskill and run it from the user's cron.
# repo.git has a read-only deploy key. app/.env and ../secrets stay on the host.
set -euo pipefail
umask 077
cd "$HOME/apps/novaskill"
base="$PWD"
exec 9>deploy.lock
flock -n 9 || exit 0
if [[ -s rollback-failed ]]; then
  echo "Review the retained backup in $(cat rollback-failed) before resuming deployments"
  exit 1
fi
repo() { git -C repo.git "$@"; }
compose() { (cd app && docker compose -p novaskill -f compose.yaml -f compose.web.yaml "$@"); }

timeout 60 git -C repo.git fetch -q --no-tags origin refs/heads/main:refs/remotes/origin/main
sha=$(repo rev-parse --verify 'refs/remotes/origin/main^{commit}')
previous=''
if [[ -s deployed ]]; then
  previous=$(cat deployed)
  [[ "$previous" != "$sha" ]] || exit 0
  repo merge-base --is-ancestor "$previous" "$sha" || { echo "Non-fast-forward main"; exit 1; }
fi
# Retry a failing revision at most once per 15 minutes. New commits bypass the delay.
if [[ -f attempted && $(cat attempted) == "$sha" ]] && (( $(date +%s) - $(stat -c %Y attempted) < 900 )); then
  exit 0
fi
echo "$sha" > attempted
exec >deploy.log 2>&1
echo "$(date -u -Is) checking $sha"
work=$(mktemp -d "$PWD/.release.XXXXXXXX")
src="$work/src"
backup="$work/backup"
bot_files=(package.json package-lock.json bot/logic.js bot/telegram.mjs bot/sheets.mjs bot/vps.mjs)
host_files=(compose.yaml compose.web.yaml Dockerfile.bot .dockerignore deploy/nginx.conf)
web_changed=0
bot_changed=0
sync_site() {
  # Keep the directory inode used by the read-only Nginx bind mount.
  rsync -rc --delay-updates --delete-delay --perms --chmod=D755,F644 "$1/site/" app/site/
}
sync_bot() {
  (cd "$1" && rsync -rcR --perms --chmod=D755,F644 "${bot_files[@]}" "$base/app/")
}
bot_status() { docker inspect -f '{{.Image}} {{.State.Running}} {{.RestartCount}}' novaskill-bot-1; }
start_bot() {
  compose up -d --no-deps --no-build --force-recreate bot || return 1
  for _ in {1..50}; do
    if docker logs novaskill-bot-1 2>&1 | grep -F 'готов к приёму сообщений.' >/dev/null &&
       [[ $(bot_status) == "$1 true 0" ]]; then
      # A duplicate poller can trigger a conflict after the first long poll.
      sleep 30
      # A bare return inside the EXIT trap can propagate the original deploy error.
      [[ $(bot_status) == "$1 true 0" ]] || return 1
      return 0
    fi
    sleep 1
  done
  return 1
}
finish() {
  code=$?
  trap - EXIT
  set +e
  if (( code != 0 )); then
    echo "$(date -u -Is) deployment failed"
    if (( web_changed )); then sync_site "$backup" || echo "$backup" > rollback-failed; fi
    if (( bot_changed )); then
      sync_bot "$backup" && docker tag novaskill-bot:previous novaskill-bot:latest &&
        start_bot "$old_image" || echo "$backup" > rollback-failed
    fi
    logger -t novaskill "Deploy failed: $sha (see deploy.log)"
  fi
  if [[ ! -s rollback-failed ]]; then rm -r -- "$work"; fi
  exit "$code"
}
trap finish EXIT
trap 'exit 1' INT TERM
mkdir "$src" "$backup"
repo archive "$sha" -- site "${bot_files[@]}" "${host_files[@]}" bot/{Code.gs,bot.test.mjs} \
  tests/{sheets,telegram,vps}.test.mjs | (umask 022 && tar -xf - -C "$src")
[[ -z $(find "$src" -type l -print -quit) ]] || { echo "Symlinks are not allowed"; exit 1; }
# Changes to host privileges, mounts and the build recipe require a separate operator review.
for file in "${host_files[@]}"; do
  cmp "app/$file" "$src/$file" || { echo "Review $file on VPS"; exit 1; }
done
compose config --quiet
for file in index.html app.js style.css mark.svg moon.svg fonts/manrope-{cyrillic,latin}-wght-normal.woff2; do
  test -s "$src/site/$file"
done
old_image=$(docker inspect -f '{{.Image}}' novaskill-bot-1)
bot_uid=$(compose config --format json | python3 -c \
  'import json,sys; print(int(json.load(sys.stdin)["services"]["bot"]["build"]["args"]["BOT_UID"]))')
timeout 360 docker build -q -f "$src/Dockerfile.bot" --build-arg "BOT_UID=$bot_uid" \
  -t novaskill-bot:candidate "$src"
image=$(docker image inspect -f '{{.Id}}' novaskill-bot:candidate)
# Exercise the candidate without network, credentials, production data or Docker socket.
isolation=(--rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges \
  --tmpfs /tmp:rw,nosuid,noexec,size=32m --memory 256m --pids-limit 96)
timeout 90 docker run "${isolation[@]}" -v "$src/tests:/app/tests:ro" \
  -v "$src/bot/bot.test.mjs:/app/bot/bot.test.mjs:ro" -v "$src/bot/Code.gs:/app/bot/Code.gs:ro" \
  -v "$src/site:/site:ro" "$image" sh -ec \
  'node --check /site/app.js && node --test bot/bot.test.mjs tests/*.test.mjs'
timeout 30 docker run "${isolation[@]}" --user 101:101 --entrypoint sh \
  -v "$src/site:/srv/report:ro" -v "$PWD/app/deploy/nginx.conf:/etc/nginx/novaskill.conf:ro" \
  "$(docker inspect -f '{{.Image}}' novaskill-web-1)" -ec '
    nginx -c /etc/nginx/novaskill.conf
    for path in / /style.css /app.js; do wget -qO /dev/null "http://127.0.0.1:8080$path"; done'
if [[ "$image" != "$old_image" ]]; then
  (cd app && rsync -rcR "${bot_files[@]}" "$backup/")
  docker tag "$old_image" novaskill-bot:previous
  bot_changed=1
  sync_bot "$src"
  docker tag "$image" novaskill-bot:latest
  start_bot "$image"
else
  sync_bot "$src"
fi
if ! diff -qr app/site "$src/site"; then
  cp -R app/site "$backup/site"
  web_changed=1
  sync_site "$src"
fi
for path in index.html style.css app.js; do
  docker exec novaskill-web-1 wget -qO - "http://127.0.0.1:8080/$path" | cmp - "$src/site/$path"
done
[[ $(bot_status) == "$image true "* ]]
if (( bot_changed )); then [[ $(bot_status) == "$image true 0" ]]; fi
echo "$sha" > "$work/deployed"
mv "$work/deployed" deployed
echo "$(date -u -Is) deployed $sha"
