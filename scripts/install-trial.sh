#!/usr/bin/env bash
# Installs a packed release as a newcomer does, on a clean Linux with an init system of its own, in a container: the
# README's command on a terminal, its questions answered with Enter, then Tavi's page, a stop, a start and an uninstall.
#
#   scripts/install-trial.sh <image> <release folder>     # debian:12 release/0.7.0
#
# The folder needs the archive for this computer's Linux (scripts/pack-archives.mjs). Docker is all it uses here.
set -euo pipefail

image="${1:?an image, such as debian:12}"
release="$(cd "${2:?the folder of a packed release}" && pwd)"
tag="tavi-install-trial:$(printf '%s' "$image" | tr -c 'a-z0-9' '-')"

# What a computer somebody logs in to has, and a clean image has not: systemd, sudo and curl. Its one account may use
# sudo without a password, which stands in for typing one.
docker build -q -t "$tag" - >/dev/null <<EOF
FROM $image
RUN apt-get update -q && DEBIAN_FRONTEND=noninteractive apt-get install -yq --no-install-recommends \
  systemd systemd-sysv dbus-user-session libpam-systemd curl ca-certificates sudo util-linux >/dev/null \
  && useradd -m -s /bin/bash me && echo 'me ALL=(ALL) NOPASSWD:ALL' >/etc/sudoers.d/me && rm -rf /var/lib/apt/lists/*
STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]
EOF

box="$(docker run -d --rm --privileged --cgroupns=host --tmpfs /run --tmpfs /tmp -v /sys/fs/cgroup:/sys/fs/cgroup:rw -v "$release:/release:ro" "$tag")"
trap 'docker kill "$box" >/dev/null' EXIT

# A login, as at the computer itself: its services run under this account's own systemd.
docker exec "$box" sh -c 'for i in $(seq 60); do systemctl is-system-running 2>/dev/null | grep -Eq "running|degraded" && break; sleep 1; done; loginctl enable-linger me; for i in $(seq 30); do [ -S "/run/user/$(id -u me)/bus" ] && break; sleep 1; done'
docker exec -i -u me -e HOME=/home/me -e SHELL=/bin/bash "$box" bash -s <<'EOF'
set -euo pipefail
export XDG_RUNTIME_DIR="/run/user/$(id -u)" TAVI_RELEASE_BASE=/release
cd ~
fail() { echo "install-trial: $1" >&2; tail -n 40 ~/install.log >&2; exit 1; }
if command -v node >/dev/null; then fail "this image has a Node.js"; fi

# Enter at every question it asks: one line at a time, as each question is written, however long the install takes.
mkfifo keys
script -qefc 'cat /release/install.sh | sh' install.log <keys >/dev/null &
installer=$!
exec 3>keys
for question in 'needs a few of this system' 'whenever you log in'; do
  for i in $(seq 600); do
    grep -q "$question" install.log 2>/dev/null && break
    kill -0 "$installer" 2>/dev/null || fail "it ended before it asked: $question"
    sleep 0.5
  done
  grep -q "$question" install.log || fail "it did not ask in five minutes: $question"
  sleep 1
  printf '\r' >&3
done
wait "$installer" || fail "the installer failed"
exec 3>&-
echo "installed, and both questions asked"

for program in bwrap socat rg; do command -v "$program" >/dev/null || fail "$program is not installed"; done
export PATH="$HOME/.local/bin:$PATH"
page() { tavi start --print-url | grep -Eo 'http://127\.0\.0\.1:[0-9]+' | head -n 1; }
answers() { curl -fsS -o /dev/null --max-time 10 "$1"; }
url="$(page)" || fail "no address for the page"
answers "$url" || fail "the page does not answer at $url"
systemctl --user is-enabled --quiet dev.tavi.serve.service || fail "it does not start at login"
echo "its page answers, and it starts at login"

# What a restart does to it: this account's services end, and start again by themselves.
sudo systemctl restart "user@$(id -u).service"
for i in $(seq 60); do answers "$url" 2>/dev/null && break; sleep 1; done
answers "$url" || fail "the page does not answer after this account's services started again"
echo "it came back by itself"

tavi stop >/dev/null
if answers "$url" 2>/dev/null; then fail "the page still answers after tavi stop"; fi
answers "$(page)" || fail "the page does not answer after a second start"
tavi uninstall --yes >/dev/null
if [ -e ~/.tavi ] || [ -e ~/.local/bin/tavi ]; then fail "the uninstall left the program"; fi
if answers "$url" 2>/dev/null; then fail "the page still answers after the uninstall"; fi
[ -d ~/.local/share/tavi ] || fail "the uninstall took the data"
echo "stopped, started, and uninstalled with its data kept"
EOF
echo "install-trial: $image is right"
