#!/usr/bin/env bash
# Installs the third-party design skills this project works with, each at a
# pinned commit, next to this script. They are not vendored (see .gitignore):
# run this once after cloning the repository.
#
#   .claude/skills/install-third-party.sh
#
# To update one: delete its folder, change its commit below, run again.
#
#   hallmark      Nutlope/hallmark        MIT         anti-AI-slop design: a hard floor, gates, a "spent" list
#   impeccable    pbakaus/impeccable      Apache-2.0  design vocabulary: critique, audit, bolder, polish…
#   stop-slop     hardikpandya/stop-slop  MIT         AI tells in prose
#   kill-ai-slop  yetone/kill-ai-slop     Apache-2.0  catalogue of visual and copy tics, with fixes
#
# Read the guidance freely. Their bundled programs are another matter: hallmark
# ships Node scripts (a linter, a theme dealer) and impeccable a launcher that
# downloads a binary on first run. Do not run those without the owner's say-so.
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p .cache

fetch() { # <name> <owner/repo> <commit>
  if [ ! -d ".cache/$1/.git" ]; then
    git clone --quiet --filter=blob:none --no-checkout "https://github.com/$2.git" ".cache/$1"
  fi
  git -C ".cache/$1" fetch --quiet origin "$3"
  git -C ".cache/$1" checkout --quiet --force "$3"
}

install() { # <name> <owner/repo> <commit> <path inside the repository>
  if [ -d "$1" ]; then
    echo "$1: already installed"
    return
  fi
  fetch "$1" "$2" "$3"
  cp -R ".cache/$1/$4" "$1"
  echo "$1: installed from $2@${3:0:7}"
}

install hallmark     Nutlope/hallmark       04977e15f3dfd6ee4b74c887dac3eb52665d6c92 skills/hallmark
install impeccable   pbakaus/impeccable     2fc5e1459efbbf06d92c7306517c286bf12490cf .claude/skills/impeccable
install kill-ai-slop yetone/kill-ai-slop    f6e2ae32b30443ec7bd0da4da971ee18d8f8ffcb skill

# stop-slop keeps its skill at the repository root.
if [ -d stop-slop ]; then
  echo "stop-slop: already installed"
else
  fetch stop-slop hardikpandya/stop-slop 8da1f030185bdfe8471220585162991eaeb970e9
  mkdir stop-slop
  cp -R .cache/stop-slop/SKILL.md .cache/stop-slop/references .cache/stop-slop/LICENSE stop-slop/
  echo "stop-slop: installed from hardikpandya/stop-slop@8da1f03"
fi
