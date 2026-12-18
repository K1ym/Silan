#!/usr/bin/env node
import { runCli } from "./index.ts";

const result = await runCli(process.argv.slice(2), {
  cwd: process.cwd(),
  stdout: (chunk) => {
    process.stdout.write(chunk);
  },
  stderr: (chunk) => {
    process.stderr.write(chunk);
  },
});

process.exitCode = result.exitCode;
