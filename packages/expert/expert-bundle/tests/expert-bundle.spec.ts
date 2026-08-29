/**
 * The bundle's substance is its patch file: the `dsh.bundle.patch` manifest
 * field must name a real, parseable patch list that inserts the expert service
 * and the browser seat and nothing else.
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import * as yaml from 'js-yaml'
import { entryListSchema } from '@deepseek-ai/cordis-plugin-include'

describe('dsh-expert-bundle', () => {
  it('declares a parseable patch list through the dsh.bundle.patch manifest field', () => {
    const root = fileURLToPath(new URL('..', import.meta.url))
    const manifest = JSON.parse(
      readFileSync(resolve(root, 'package.json'), 'utf8'),
    ) as {
      dependencies?: Record<string, string>
      dsh?: { bundle?: { patch?: string } }
    }
    expect(manifest.dsh?.bundle?.patch).toBe('./cordis.patch.yml')
    const parsed = yaml.load(
      readFileSync(resolve(root, manifest.dsh!.bundle!.patch!), 'utf8'),
      { schema: entryListSchema },
    )
    expect(Array.isArray(parsed)).toBe(true)
    const rows = (parsed as { insert?: { id?: string; name?: string }[] }[]).flatMap(
      patch => patch.insert ?? [],
    )
    // The expert service and the browser seat are the whole patch.
    expect(rows).toEqual([
      { id: 'expert', name: '@deepseek-ai/dsh-expert' },
      { id: 'ui-expert', name: '@deepseek-ai/dsh-client-ui-expert' },
    ])
    // The model-facing tool row is preset-plane and deliberately absent here;
    // the shipped presets carry `tool-expert` themselves.
    expect(rows.filter(row => row.id === 'tool-expert')).toHaveLength(0)
  })

  it('declares every inserted plugin in its own dependencies', () => {
    const root = fileURLToPath(new URL('..', import.meta.url))
    const manifest = JSON.parse(
      readFileSync(resolve(root, 'package.json'), 'utf8'),
    ) as { dependencies?: Record<string, string> }
    for (const packageName of [
      '@deepseek-ai/dsh-expert',
      '@deepseek-ai/dsh-client-ui-expert',
      // tool-expert rides along so a preset row that injects the host service
      // resolves after `dsh plugin add` without an extra install.
      '@deepseek-ai/dsh-tool-expert',
    ]) {
      expect(manifest.dependencies).toHaveProperty(packageName)
    }
  })
})
