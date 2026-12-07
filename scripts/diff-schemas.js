// Compares the configuration schemas of two Biome versions, to help maintainers update the shared configs.
// See CONTRIBUTING.md for the full update routine.
//
// Usage: npm run diff-schemas -- [fromVersion] [toVersion]
// - fromVersion defaults to the version of the `$schema` URL in biome.json
// - toVersion defaults to the latest version of @biomejs/biome published on npm
//
// Exits with code 1 if a rule used in our configs no longer exists in its group in the target version.
import { readdir, readFile } from 'node:fs/promises'

const LATEST_VERSION_URL = 'https://registry.npmjs.org/@biomejs/biome/latest'
const MAIN_CONFIG_FILE = 'biome.json'
const CONFIG_FILE_PATTERN = /^biome(\..+)?\.json$/
const SCHEMA_VERSION_PATTERN = /\/schemas\/([^/]+)\/schema\.json$/
// The option walk stops at this definition: rules are compared separately, and their options would flood the output.
const RULES_DEF_NAME = 'Rules'

// #region Fetching

/**
 * Builds the URL of the configuration schema published for a given Biome version.
 * @param {string} version The Biome version, like `2.6.10`.
 * @returns {string} The schema URL.
 */
function getSchemaUrl(version) {
  return `https://biomejs.dev/schemas/${version}/schema.json`
}

/**
 * Downloads and parses a JSON document.
 * @param {string} url The URL of the document.
 * @returns {Promise<any>} The parsed document.
 */
async function fetchJson(url) {
  const response = await fetch(url)
  if (!response.ok) {
    throw new Error(`Failed to fetch ${url}: HTTP ${response.status}`)
  }
  return response.json()
}

/**
 * Gets the latest version of Biome published on npm.
 * @returns {Promise<string>} The latest version.
 */
async function getLatestVersion() {
  const manifest = await fetchJson(LATEST_VERSION_URL)
  return manifest.version
}

/**
 * Gets the Biome version targeted by the main config file, from its `$schema` URL.
 * @returns {Promise<string>} The configured version.
 */
async function getConfiguredVersion() {
  const config = JSON.parse(await readFile(MAIN_CONFIG_FILE, 'utf8'))
  const match = SCHEMA_VERSION_PATTERN.exec(config.$schema ?? '')
  if (!match) {
    throw new Error(`Can't read the Biome version from the $schema URL in ${MAIN_CONFIG_FILE}`)
  }
  return match[1]
}

// #endregion

// #region Schema reading

/**
 * Gets the definitions of a schema (older schemas use `definitions` instead of `$defs`).
 * @param {any} schema The schema.
 * @returns {Record<string, any>} The definitions, by name.
 */
function getDefs(schema) {
  return schema.$defs ?? schema.definitions ?? {}
}

/**
 * Lists the names of the definitions referenced by a schema node, through `anyOf`, `oneOf` and `allOf`.
 * @param {any} node The schema node.
 * @returns {string[]} The referenced definition names.
 */
function getRefNames(node) {
  if (node.$ref) {
    return [node.$ref.split('/').pop()]
  }
  const variants = [...(node.anyOf ?? []), ...(node.oneOf ?? []), ...(node.allOf ?? [])]
  return variants.flatMap((variant) => getRefNames(variant))
}

/**
 * Follows the references of a schema node until it finds a definition that has properties.
 * @param {any} node The schema node.
 * @param {Record<string, any>} defs The schema definitions.
 * @returns {any | undefined} The first definition with properties, if any.
 */
function findObjectDef(node, defs) {
  for (const name of getRefNames(node)) {
    const def = defs[name]
    if (def?.properties) {
      return def
    }
    const nested = def ? findObjectDef(def, defs) : undefined
    if (nested) {
      return nested
    }
  }
  return undefined
}

/**
 * Lists the rules of a schema, by group.
 * @param {any} schema The schema.
 * @returns {Map<string, Map<string, string>>} For each group, the description of each rule, by rule name.
 */
function getRuleGroups(schema) {
  const defs = getDefs(schema)
  const groups = new Map()
  for (const [groupName, groupNode] of Object.entries(defs[RULES_DEF_NAME]?.properties ?? {})) {
    // Entries like `preset` or `recommended` don't lead to a group of rules
    const groupDef = findObjectDef(groupNode, defs)
    if (!groupDef) {
      continue
    }
    const rules = new Map()
    for (const [ruleName, ruleNode] of Object.entries(groupDef.properties)) {
      rules.set(ruleName, (ruleNode.description ?? '').split('\n')[0])
    }
    groups.set(groupName, rules)
  }
  return groups
}

/**
 * Lists the paths of all the configuration options of a schema (like `markdown.formatter.proseWrap`), except rules.
 * @param {any} schema The schema.
 * @returns {Set<string>} The option paths.
 */
function getOptionPaths(schema) {
  const defs = getDefs(schema)
  const paths = new Set()

  /**
   * Adds the option paths found under a schema node.
   * @param {any} node The schema node.
   * @param {string} path The path of the node.
   * @param {string[]} visitedDefs The definitions already followed on this path, to avoid infinite loops.
   */
  function walk(node, path, visitedDefs) {
    for (const name of getRefNames(node)) {
      if (name !== RULES_DEF_NAME && !visitedDefs.includes(name) && defs[name]) {
        walk(defs[name], path, [...visitedDefs, name])
      }
    }
    for (const [key, child] of Object.entries(node.properties ?? {})) {
      const childPath = path ? `${path}.${key}` : key
      paths.add(childPath)
      walk(child, childPath, visitedDefs)
    }
    if (node.items && typeof node.items === 'object') {
      walk(node.items, `${path}[]`, visitedDefs)
    }
  }

  walk(schema, '', [])
  return paths
}

// #endregion

// #region Config reading

/**
 * Lists the rules set in the config files of this repository, including in overrides.
 * @returns {Promise<{ file: string, group: string, rule: string }[]>} The rules, with the file and group they're set in.
 */
async function getUsedRules() {
  const files = (await readdir('.')).filter((file) => CONFIG_FILE_PATTERN.test(file))
  const usedRules = []
  for (const file of files) {
    const config = JSON.parse(await readFile(file, 'utf8'))
    const ruleSets = [config.linter?.rules, ...(config.overrides ?? []).map((override) => override.linter?.rules)]
    for (const ruleSet of ruleSets) {
      for (const [group, rules] of Object.entries(ruleSet ?? {})) {
        // Skips entries like `preset`, and groups set to a single severity
        if (typeof rules !== 'object') {
          continue
        }
        for (const rule of Object.keys(rules)) {
          usedRules.push({ file, group, rule })
        }
      }
    }
  }
  return usedRules
}

// #endregion

// #region Report

/**
 * Finds the group of a rule.
 * @param {Map<string, Map<string, string>>} groups The rules, by group.
 * @param {string} rule The rule name.
 * @returns {string | undefined} The group name, if the rule exists.
 */
function findGroup(groups, rule) {
  for (const [group, rules] of groups) {
    if (rules.has(rule)) {
      return group
    }
  }
  return undefined
}

/**
 * Prints the status of the rules used in our configs, in the target version.
 * @param {{ file: string, group: string, rule: string }[]} usedRules The rules used in our configs.
 * @param {Map<string, Map<string, string>>} toGroups The rules of the target version, by group.
 * @returns {boolean} Whether all the used rules still exist in the same group.
 */
function reportUsedRules(usedRules, toGroups) {
  console.log('\n## Rules used in our configs\n')
  let isValid = true
  for (const { file, group, rule } of usedRules) {
    if (toGroups.get(group)?.has(rule)) {
      continue
    }
    isValid = false
    const newGroup = findGroup(toGroups, rule)
    const status = newGroup ? `moved to ${newGroup}` : 'not found (renamed or removed?)'
    console.log(`- ${group}.${rule} (${file}): ${status}`)
  }
  if (isValid) {
    console.log(`All ${usedRules.length} rules still exist in the same group.`)
  }
  return isValid
}

/**
 * Prints the rules added to and removed from each group.
 * @param {Map<string, Map<string, string>>} fromGroups The rules of the current version, by group.
 * @param {Map<string, Map<string, string>>} toGroups The rules of the target version, by group.
 */
function reportRuleChanges(fromGroups, toGroups) {
  console.log('\n## Rule changes\n')
  let hasChanges = false
  const groupNames = new Set([...fromGroups.keys(), ...toGroups.keys()])
  for (const group of groupNames) {
    const fromRules = fromGroups.get(group) ?? new Map()
    const toRules = toGroups.get(group) ?? new Map()
    const added = [...toRules.keys()].filter((rule) => !fromRules.has(rule))
    const removed = [...fromRules.keys()].filter((rule) => !toRules.has(rule))
    if (added.length === 0 && removed.length === 0) {
      continue
    }
    hasChanges = true
    console.log(`### ${group}\n`)
    for (const rule of added) {
      const previousGroup = findGroup(fromGroups, rule)
      const origin = previousGroup ? ` (moved from ${previousGroup})` : ''
      console.log(`+ ${rule}${origin}: ${toRules.get(rule)}`)
    }
    for (const rule of removed) {
      const newGroup = findGroup(toGroups, rule)
      const destination = newGroup ? `moved to ${newGroup}` : 'renamed or removed'
      console.log(`- ${rule} (${destination})`)
    }
    console.log('')
  }
  if (!hasChanges) {
    console.log('No rule added, moved or removed.')
  }
}

/**
 * Prints the configuration options added and removed.
 * @param {Set<string>} fromPaths The option paths of the current version.
 * @param {Set<string>} toPaths The option paths of the target version.
 */
function reportOptionChanges(fromPaths, toPaths) {
  console.log('\n## Configuration option changes\n')
  const added = [...toPaths].filter((path) => !fromPaths.has(path)).sort((a, b) => a.localeCompare(b))
  const removed = [...fromPaths].filter((path) => !toPaths.has(path)).sort((a, b) => a.localeCompare(b))
  for (const path of added) {
    console.log(`+ ${path}`)
  }
  for (const path of removed) {
    console.log(`- ${path}`)
  }
  if (added.length === 0 && removed.length === 0) {
    console.log('No option added or removed.')
  }
}

// #endregion

const [fromArg, toArg] = process.argv.slice(2)
const fromVersion = fromArg ?? (await getConfiguredVersion())
const toVersion = toArg ?? (await getLatestVersion())
console.log(`# Biome schema changes: ${fromVersion} -> ${toVersion}`)

const [fromSchema, toSchema] = await Promise.all([
  fetchJson(getSchemaUrl(fromVersion)),
  fetchJson(getSchemaUrl(toVersion)),
])
const fromRuleGroups = getRuleGroups(fromSchema)
const toRuleGroups = getRuleGroups(toSchema)

const isValid = reportUsedRules(await getUsedRules(), toRuleGroups)
reportRuleChanges(fromRuleGroups, toRuleGroups)
reportOptionChanges(getOptionPaths(fromSchema), getOptionPaths(toSchema))

if (!isValid) {
  process.exitCode = 1
}
