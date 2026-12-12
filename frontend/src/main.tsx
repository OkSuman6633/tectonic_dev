import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import 'react-grid-layout/css/styles.css'
import 'react-resizable/css/styles.css'
import './index.css'
import { authRequired, getToken, installAuthFetch, verifySession } from './services/auth'
import { getPlan } from './services/plans'
import { LoginScreen } from './components/auth/LoginScreen'

installAuthFetch()
try {
  if (localStorage.getItem('theme') === 'light') document.documentElement.classList.add('light')
} catch { /* default theme */ }

const root = createRoot(document.getElementById('root')!)

// Sign-in is settled before the Studio loads: its stores restore the signed-in user's own history.
const start = async () => {
  const needAuth = await authRequired()
  if (needAuth && !(getToken() && await verifySession())) {
    root.render(<StrictMode><LoginScreen /></StrictMode>)
    return
  }
  // A signed-in user who has not picked/verified a plan yet or whose subscription has expired chooses + pays first.
  if (needAuth && getToken()) {
    const status = await getPlan()
    const isExpired = Boolean(status?.is_expired || status?.subscription_status === 'expired');
    const needsOnboarding = Boolean(status?.requires_onboarding_checkout);
    if (status && (!status.plan_id || isExpired || needsOnboarding)) {
      const { PlanPicker } = await import('./components/plans/PlanPicker.tsx')
      root.render(<StrictMode><PlanPicker expired={isExpired} onboarding={needsOnboarding} /></StrictMode>)
      return
    }
  }
  const { default: App } = await import('./App.tsx')
  root.render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
}

start()
