#!/usr/bin/env node
// Fake `gh` CLI for tests. Backed by a JSON state file (path in GH_FAKE_STATE) so tests can flip
// a PR's GitHub state. Supports:
//   `gh pr view <url> --json ...`
//   `gh pr list --repo <[host/]owner/repo> --head <branch> --state all ...`
//   `gh api --hostname <host> user`
// When GH_FAKE_LOG is set, each invocation is appended as one JSON line {"argv":[...],"ts":...}.
// State shape: {prs: [...], fail: bool, failUrls: [url], apiFail: bool, login: "horacioh"}.
// Each PR may carry an `author` ({login}) field; default author is the state's `login`.
import * as fs from 'node:fs'

const statePath = process.env.GH_FAKE_STATE
const logPath = process.env.GH_FAKE_LOG

function loadState() {
  if (!statePath) return {prs: [], fail: false, failUrls: [], apiFail: false, login: 'horacioh'}
  try {
    const s = JSON.parse(fs.readFileSync(statePath, 'utf8'))
    if (!s || typeof s !== 'object') return {prs: [], fail: false, failUrls: [], apiFail: false, login: 'horacioh'}
    return {
      prs: Array.isArray(s.prs) ? s.prs : [],
      fail: s.fail === true,
      failUrls: Array.isArray(s.failUrls) ? s.failUrls.map((u) => String(u).toLowerCase()) : [],
      apiFail: s.apiFail === true,
      login: typeof s.login === 'string' && s.login ? s.login : 'horacioh',
    }
  } catch {
    return {prs: [], fail: false, failUrls: [], apiFail: false, login: 'horacioh'}
  }
}

function logCall(argv) {
  if (!logPath) return
  try {
    fs.appendFileSync(logPath, JSON.stringify({argv, ts: Date.now()}) + '\n')
  } catch {
    // ignore
  }
}

const argv = process.argv.slice(2)
logCall(argv)

// Minimal flag parser: --flag value pairs, positional otherwise.
const flags = {}
const positional = []
for (let i = 0; i < argv.length; i++) {
  const a = argv[i]
  if (a.startsWith('--')) {
    const name = a.slice(2)
    const next = argv[i + 1]
    if (next !== undefined && !next.startsWith('--')) {
      flags[name] = next
      i++
    } else {
      flags[name] = true
    }
  } else {
    positional.push(a)
  }
}

const cmd = positional[0] // 'pr' | 'api'
const sub = positional[1] // 'view' | 'list' | 'user'

function prAuthor(state, pr) {
  if (pr.author && typeof pr.author === 'object' && typeof pr.author.login === 'string') return pr.author.login
  return state.login
}

function main() {
  const state = loadState()
  if (state.fail) {
    process.stderr.write('error connecting to api.github.com\n')
    process.exit(1)
  }
  if (cmd === 'api') {
    // `gh api --hostname <host> user` → {"login": "..."}.
    if (sub !== 'user') {
      process.stderr.write(`fake-gh: unknown api subcommand ${sub}\n`)
      process.exit(1)
    }
    if (state.apiFail) {
      process.stderr.write('HTTP 500: Internal Server Error\n')
      process.exit(1)
    }
    process.stdout.write(JSON.stringify({login: state.login}))
    return
  }
  if (cmd !== 'pr') {
    process.stderr.write(`fake-gh: unknown command ${cmd}\n`)
    process.exit(1)
  }
  if (sub === 'view') {
    const url = positional[2]
    const urlLower = String(url).toLowerCase()
    if (state.failUrls.includes(urlLower)) {
      process.stderr.write('HTTP 404: Not Found\n')
      process.exit(1)
    }
    const pr = state.prs.find((p) => p.url && p.url.toLowerCase() === urlLower)
    if (!pr) {
      process.stderr.write('GraphQL: Could not resolve to a PullRequest\n')
      process.exit(1)
    }
    const fields = typeof flags.json === 'string' ? flags.json.split(',') : ['state', 'mergedAt']
    const out = {}
    for (const f of fields) {
      if (f === 'state') out.state = pr.state
      else if (f === 'mergedAt') out.mergedAt = pr.mergedAt ?? null
      else if (f === 'number') out.number = pr.number
      else if (f === 'url') out.url = pr.url
      else if (f === 'createdAt') out.createdAt = pr.createdAt
      else if (f === 'headRefName') out.headRefName = pr.headRefName
      else if (f === 'author') out.author = {login: prAuthor(state, pr)}
    }
    process.stdout.write(JSON.stringify(out))
    return
  }
  if (sub === 'list') {
    const repoArg = flags.repo // "owner/repo" or "[host/]owner/repo"
    const head = flags.head
    // Match on repository case-insensitively. repoArg may be "owner/repo" or "host/owner/repo".
    const repoLower = String(repoArg ?? '').toLowerCase()
    const matches = state.prs.filter((p) => {
      // Build the candidate repo args for the PR.
      const repoCand = p.repository ?? ''
      const hostCand = p.host ?? 'github.com'
      const cands = [repoCand.toLowerCase()]
      if (hostCand !== 'github.com') cands.push(`${hostCand}/${repoCand}`.toLowerCase())
      return cands.includes(repoLower) && p.headRefName === head
    })
    const fields =
      typeof flags.json === 'string' ? flags.json.split(',') : ['number', 'url', 'state', 'createdAt', 'headRefName']
    const out = matches.map((p) => {
      const o = {}
      for (const f of fields) {
        if (f === 'number') o.number = p.number
        else if (f === 'url') o.url = p.url
        else if (f === 'state') o.state = p.state
        else if (f === 'createdAt') o.createdAt = p.createdAt
        else if (f === 'headRefName') o.headRefName = p.headRefName
        else if (f === 'author') o.author = {login: prAuthor(state, p)}
      }
      return o
    })
    process.stdout.write(JSON.stringify(out))
    return
  }
  process.stderr.write(`fake-gh: unknown pr subcommand ${sub}\n`)
  process.exit(1)
}

main()
