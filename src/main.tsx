import './index.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { initMrcapRuntime, ToastProvider } from 'mrcap-ui'
import { App } from './App'

initMrcapRuntime()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ToastProvider>
      <App />
    </ToastProvider>
  </StrictMode>,
)
