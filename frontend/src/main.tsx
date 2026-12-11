import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

const root = document.getElementById('root')
if (!root) {
  throw new Error('Не найден корневой элемент SmartFarm')
}

createRoot(root).render(
  <StrictMode>
    <main>
      <h1>SmartFarm</h1>
      <p>Каркас интерфейса готов. Данные теплицы появятся после подключения API.</p>
    </main>
  </StrictMode>,
)
