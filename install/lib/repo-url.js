'use strict';

// Keeping a login out of the harness repo URL. The URL is written into committed files and handed to git, so a
// login is taken out where it is clear which part it is. Where it is not, the URL is refused: a wrong cut would
// store a piece of a token, or fetch the harness from a host the person did not name.

const fs = require('node:fs');

const DEFAULT_REPO_URL = 'https://github.com/anudeeps28/claude-code-harness';

const NO_LOGIN_HELP = 'Give a URL without a login, and write an @ in its path as %40. '
  + 'For a private repo, use git\'s own login (a credential helper) or --local <path>.';

// The longest URL or path that is read: longer ones are nobody's, and take long to look through.
const MAX_LENGTH = 4096;

// A host with an optional port.
const isHost = (text) => /^(\[[0-9a-f:.]+\]|[^:@[\]\s'"]+)(:\d*)?$/i.test(text);
// A host that is unlikely to be the first part of a token: it has a dot, or is this machine.
const isFullHost = (text) => isHost(text) && /^\[|\.|^localhost(:|$)/i.test(text);
// An @ followed by what reads as a host and a path.
const HOST_AFTER_AT = /@([\w-]+(\.[\w-]+)+(:\d+)?|[\w.-]+:\d+)\//;

// `keepsUser` is for ssh and codecommit: they need the user name, which is no secret, but not a password.
function cleanAuthority(scheme, rest, keepsUser) {
  const authority = /^[^/?#\\]*/.exec(rest)[0];
  const tail = rest.slice(authority.length);
  const isFile = /^file:/i.test(scheme);
  if (isFile && !authority.includes('@')) return `${scheme}${rest}`;
  if (!rest.includes('@')) return isHost(authority) ? `${scheme}${rest}` : null;

  const inAuthority = authority.lastIndexOf('@');
  const user = (login) => (keepsUser ? `${login.split(':')[0]}@` : '');
  if (inAuthority !== -1) {
    const [login, host] = [authority.slice(0, inAuthority), authority.slice(inAuthority + 1)];
    if (!isHost(host)) return null;
    if (tail.includes('@') && !(keepsUser && !login.includes(':'))) return null;
    return `${scheme}${user(login)}${host}${tail}`;
  }
  if (isHost(authority)) return isFullHost(authority) && !HOST_AFTER_AT.test(tail) ? `${scheme}${rest}` : null;
  // "user:to" is no host, so the login goes on to the one @ there is.
  const [login, after, ...more] = rest.split('@');
  return more.length || !isHost(/^[^/?#\\]*/.exec(after)[0]) ? null : `${scheme}${user(login)}${after}`;
}

// What has no scheme: git's own user@host:path, or a path.
function cleanPath(text) {
  if (/^[a-z]:[\\/]/i.test(text)) return text;
  if (/^[^@/\\:]+@(\[[0-9a-f:.]+\]|[^@/\\:]+):/i.test(text)) return text;
  const hasLogin = /^(\.{0,2}[/\\]+)?[^/\\]*:.*@/.test(text) || /^[/\\]{2}[^/\\]*@/.test(text);
  if (hasLogin) return null;
  const isPlainPath = /^(\.{0,2}|~[^/\\]*)[/\\]/.test(text);
  return !isPlainPath && (HOST_AFTER_AT.test(text) || /@[^@/\\]+:/.test(text)) ? null : text;
}

/**
 * The repo URL without its login, or null when it is not clear whether it holds one or where that ends. A path
 * stays as it is, and so does the user name of an ssh URL. An http(s) URL also loses its query and fragment.
 */
function cleanRepoUrl(url) {
  const text = String(url).trim();
  if (text.length > MAX_LENGTH) return null;
  const helper = /^([a-z0-9-]+::)(.*)$/is.exec(text);
  const isCodecommit = /^codecommit:/i.test(text);
  if (helper && !isCodecommit) {
    const address = cleanRepoUrl(helper[2]);
    return address === null ? null : `${helper[1]}${address}`;
  }
  const address = helper ? helper[2] : text;
  const scheme = /^[a-z][a-z0-9+.-]*:\/\//i.exec(address)?.[0];
  if (!scheme) return cleanPath(text);
  const rest = address.slice(scheme.length);
  if (isCodecommit) return /:[^/]*@/.test(rest) ? null : text;
  const clean = cleanAuthority(scheme, rest, /ssh/i.test(scheme));
  return clean !== null && /^https?:/i.test(scheme) ? clean.replace(/[?#].*$/s, '') : clean;
}

// The text with the user-info part of every URL removed, for a message that is not ours. A token may hold an
// unencoded slash or quote, so everything up to the last @ goes, even when a path has one.
function hideUserInfo(text) {
  const all = String(text);
  // Cut between words, so no part of a login is left without its @.
  const read = all.length > MAX_LENGTH ? all.slice(0, MAX_LENGTH).replace(/\S*$/, '') : all;
  return read.replace(/([a-z][a-z0-9+.-]*:\/\/)\S*@/gi, '$1');
}

// A value given where a folder or a name belongs, as it may be printed: a URL there can hold a login.
const shown = (value) => (/@|:\/\//.test(String(value)) ? '(not shown: it may hold a login)' : String(value));

// Whether a recorded --local path is really a URL, which can hold a login.
const isUrlAsPath = (value) => typeof value === 'string' && (value.length > MAX_LENGTH
  || (/:[\\/]|:.*@/.test(value.replace(/^[a-z]:(?=[\\/])/i, '')) && !fs.existsSync(value)));

/**
 * What a manifest's `update` block holds of a login: `update` without it, `replaced` as [old text, new text] for
 * each value that changed, and `unclear` when the repo URL cannot be cleaned.
 */
function readUpdateLogin(update) {
  const old = update && typeof update === 'object' ? update : {};
  const hasUrl = typeof old.repoUrl === 'string' && old.repoUrl.trim() !== '';
  const repoUrl = hasUrl ? cleanRepoUrl(old.repoUrl) : null;
  const badPath = isUrlAsPath(old.localPath);
  const urlChanged = hasUrl && repoUrl !== null && repoUrl !== old.repoUrl.trim();
  return {
    unclear: hasUrl && repoUrl === null,
    replaced: [
      ...(urlChanged ? [[old.repoUrl, repoUrl]] : []),
      ...(badPath ? [[old.localPath, repoUrl || DEFAULT_REPO_URL]] : []),
    ],
    update: { ...old, ...(urlChanged ? { repoUrl } : {}), ...(badPath ? { localPath: null } : {}) },
  };
}

module.exports = { DEFAULT_REPO_URL, NO_LOGIN_HELP, cleanRepoUrl, hideUserInfo, shown, readUpdateLogin };
