import { createRoot } from 'react-dom/client'
import { App } from './App'
import { loadPreferences } from './preferences'
import './styles.css'

document.documentElement.dataset.platform = window.embed.platform
const show = (): void => createRoot(document.getElementById('root')!).render(<App />)
// Without them, the interface starts with the defaults.
void loadPreferences().then(show, show)
