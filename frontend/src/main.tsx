import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/golos-text'
import { App } from './App'
import './styles.css'
import './workspace.css'
import './greenhouse.css'
import './login.css'

const root = document.getElementById('root')
if (!root) throw new Error('Не найден корневой элемент SmartFarm')

createRoot(root).render(<StrictMode><App /></StrictMode>)
