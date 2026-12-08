#!/bin/sh
set -eu

# Ensure SQLite schema is up to date before booting the SvelteKit Node server
./node_modules/.bin/drizzle-kit push --force

exec node build/index.js
