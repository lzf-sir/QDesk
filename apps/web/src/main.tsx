import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@qdesk/ui'
import App from './App'

const rootEl = document.getElementById('root')
if (!rootEl) {
  throw new Error('QDesk: #root 挂载点缺失')
}

createRoot(rootEl).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
