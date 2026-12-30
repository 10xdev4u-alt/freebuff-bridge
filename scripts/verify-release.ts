#!/usr/bin/env -S npx tsx
import { runReleaseVerifyCli } from '../src/release-check.js';

process.exitCode = runReleaseVerifyCli(process.argv.slice(2));
