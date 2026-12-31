// Monaco has no types for its language definitions.
declare module 'monaco-editor/languages/definitions/*' {
  import type { languages } from 'monaco-editor/editor.js'
  export const conf: languages.LanguageConfiguration
  export const language: languages.IMonarchLanguage
}
