import { languages } from 'monaco-editor/editor.js'
import * as css from 'monaco-editor/languages/definitions/css/css.js'
import * as dockerfile from 'monaco-editor/languages/definitions/dockerfile/dockerfile.js'
import * as html from 'monaco-editor/languages/definitions/html/html.js'
import * as ini from 'monaco-editor/languages/definitions/ini/ini.js'
import * as javascript from 'monaco-editor/languages/definitions/javascript/javascript.js'
import * as markdown from 'monaco-editor/languages/definitions/markdown/markdown.js'
import * as shell from 'monaco-editor/languages/definitions/shell/shell.js'
import * as typescript from 'monaco-editor/languages/definitions/typescript/typescript.js'
import * as xml from 'monaco-editor/languages/definitions/xml/xml.js'
import * as yaml from 'monaco-editor/languages/definitions/yaml/yaml.js'

// Colors for files that aren't Arduino or Python code. They have no suggestions or checks.

interface FileType { conf: languages.LanguageConfiguration; language: languages.IMonarchLanguage }

/** Monaco colors JSON only together with a checker that isn't used here. */
const json: FileType = {
  conf: {
    comments: { lineComment: '//', blockComment: ['/*', '*/'] },
    brackets: [['{', '}'], ['[', ']']],
    autoClosingPairs: [{ open: '{', close: '}' }, { open: '[', close: ']' }, { open: '"', close: '"', notIn: ['string'] }]
  },
  language: {
    tokenizer: {
      root: [
        [/"(?:[^"\\]|\\.)*"(?=\s*:)/, 'key'],
        [/"(?:[^"\\]|\\.)*"?/, 'string'],
        [/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/, 'number'],
        [/\b(?:true|false|null)\b/, 'constant'],
        [/\/\/.*/, 'comment'],
        [/\/\*/, 'comment', '@comment'],
        [/[{}[\]]/, '@brackets'],
        [/[,:]/, 'delimiter']
      ],
      comment: [[/\*\//, 'comment', '@pop'], [/[^*]+|\*/, 'comment']]
    }
  }
}

/** JavaScript and TypeScript, with functions and constants colored as in Arduino code. */
const script = ({ conf, language }: FileType): FileType => ({
  conf,
  language: {
    ...language,
    scriptConstants: ['true', 'false', 'null', 'undefined', 'NaN', 'Infinity'],
    tokenizer: {
      ...language.tokenizer,
      common: [
        [/[a-zA-Z_$][\w$]*(?=\s*\()/, { cases: { '@keywords': 'keyword', '@default': 'function' } }],
        [/[a-z][\w$]*|NaN\b|Infinity\b/, { cases: { '@scriptConstants': 'constant', '@keywords': 'keyword', '@default': 'identifier' } }],
        ...language.tokenizer.common!
      ]
    }
  }
})

const FILE_TYPES: [id: string, type: FileType, names: RegExp][] = [
  ['json', json, /\.(json|jsonc|geojson|webmanifest)$/i],
  ['shell', shell, /(\.(sh|bash|zsh|ksh)|(^|\/)\.(bashrc|zshrc|profile|bash_profile|bash_aliases))$/i],
  ['yaml', yaml, /\.ya?ml$/i],
  ['markdown', markdown, /\.(md|markdown)$/i],
  ['ini', ini, /(\.(ini|cfg|conf|toml|properties|env|service|timer|desktop)|(^|\/)config\.txt)$/i],
  ['xml', xml, /\.(xml|svg|plist)$/i],
  ['html', html, /\.html?$/i],
  ['css', css, /\.css$/i],
  ['javascript', script(javascript), /\.(js|mjs|cjs|jsx)$/i],
  ['typescript', script(typescript), /\.([mc]?ts|tsx)$/i],
  ['dockerfile', dockerfile, /(^|\/)(dockerfile|[^/]+\.dockerfile)$/i]
]

for (const [id, { conf, language }] of FILE_TYPES) {
  languages.register({ id, mimetypes: [`text/${id}`] })
  languages.setLanguageConfiguration(id, conf)
  // Without the ending, the theme's rules are the same for every language.
  languages.setMonarchTokensProvider(id, { ...language, tokenPostfix: '' })
}

/** The language of a file by its name, or by its first line, such as #!/bin/bash, if it has no ending. */
export function fileTypeOf(path: string, text = ''): string {
  const type = FILE_TYPES.find(([, , names]) => names.test(path))
  if (type) return type[0]
  if (path.slice(path.lastIndexOf('/') + 1).includes('.')) return 'plaintext'
  const program = /^#!.*?\b(python|node|bash|dash|zsh|ksh|sh)[\d.]*(\s|$)/.exec(text)?.[1]
  if (!program) return 'plaintext'
  return program === 'python' ? 'python' : program === 'node' ? 'javascript' : 'shell'
}
