import { createRoot } from 'react-dom/client'
import { App } from './App'
import './styles.css'

document.documentElement.dataset.platform = window.embed.platform
createRoot(document.getElementById('root')!).render(<App />)
