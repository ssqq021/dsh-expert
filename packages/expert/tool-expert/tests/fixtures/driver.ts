#!/usr/bin/env node
/** Test driver: summon → adoption → team delegation through a real Loader composition. */

import { boot, resolveConfigPath } from '@deepseek-ai/dsh-app-boot'
import { runFixtureTurn } from '@deepseek-ai/dsh-loader-smoke'

const configPath = process.argv[2]
if (configPath === undefined) throw new Error('expert composition driver requires a config path')

const ctx = await boot('expert-composition-e2e', resolveConfigPath(configPath, undefined))
try {
  await runFixtureTurn(ctx, { task: 'review the codebase for security issues' })
} finally {
  await ctx.fiber.dispose()
}
