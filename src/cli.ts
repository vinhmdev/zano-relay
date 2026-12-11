#!/usr/bin/env node
// Package bin (dist/cli.js) kept at this path for the Makefile, pm2 and launchd; the entrypoint
// itself lives in bootstrap/ (see docs/known-violations.md).
import { CliModule } from "./bootstrap/cli_module.ts";

await CliModule.main(process.argv);
