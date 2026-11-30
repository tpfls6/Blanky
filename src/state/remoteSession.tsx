import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { ALREADY_REGISTERED, accountFromAuth, authErrorMessage, forgetAccountData, oauthRedirectError, signupOutcome } from '../services/auth/account.ts'
import { signInWithGoogle as startGoogleSignIn } from '../services/auth/index.ts'
import { getSupabaseClient } from '../services/supabase/client.ts'
import { emailError, passwordError, signupErrors, type SignupInput } from '../utils/account.ts'
import { SessionContext, type Account, type SignupOutcome } from './useSession.ts'
import { retainLegacyLibrary } from '../services/auth/legacyLibrary.ts'
import { publicUrl } from '../platform/index.ts'
import { touchClientDevice } from '../services/devices/index.ts'

export function RemoteSessionProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<Account | null>(null)
  const [loading, setLoading] = useState(true)
  const [authError, setAuthError] = useState('')
  useEffect(() => {
    const client = getSupabaseClient()
    const callbackError = oauthRedirectError(new URL(window.location.href))
    if (callbackError) queueMicrotask(() => { if (!cancelled) setAuthError(callbackError) })
    let cancelled = false
    let generation = 0
    const apply = (authUser: Parameters<typeof accountFromAuth>[0] | null) => {
      if (cancelled) return
      const account = authUser ? accountFromAuth(authUser) : null
      if (account) retainLegacyLibrary(account)
      if (account) void touchClientDevice(account.id).catch(() => undefined)
      if (account) setAuthError('')
      setUser(account); setLoading(false)
    }
    const { data: { subscription } } = client.auth.onAuthStateChange((_event, session) => {
      generation += 1
      apply(session?.user ?? null)
    })
    const initial = generation
    void client.auth.getSession().then(({ data, error }) => {
      if (cancelled) return
      if (error && !callbackError) setAuthError(authErrorMessage(error))
      if (generation !== initial) return
      apply(data.session?.user ?? null)
    }).catch(() => {
      if (!cancelled) { setAuthError('로그인 세션을 확인하지 못했습니다. 다시 로그인해 주세요.'); setLoading(false) }
    })
    return () => { cancelled = true; subscription.unsubscribe() }
  }, [])

  const signInWithGoogle = useCallback(async () => {
    try { await startGoogleSignIn(); setAuthError(''); return null }
    catch (error) { return error instanceof Error ? authErrorMessage(error) : 'Google 로그인을 시작하지 못했습니다.' }
  }, [])

  const signIn = useCallback(async (email: string, password: string) => {
    const invalid = emailError(email)
    if (invalid) return invalid
    if (!password) return '비밀번호를 입력해 주세요.'
    try {
      const { error } = await getSupabaseClient().auth.signInWithPassword({ email: email.trim().toLowerCase(), password })
      if (error) return authErrorMessage(error)
      setAuthError('')
      return null
    } catch { return '인증 서버에 연결하지 못했습니다.' }
  }, [])
  const signUp = useCallback(async (input: SignupInput): Promise<SignupOutcome> => {
    const invalid = Object.values(signupErrors(input))[0]
    if (invalid) return { error: invalid }
    const email = input.email.trim().toLowerCase()
    try {
      const { data, error } = await getSupabaseClient().auth.signUp({ email, password: input.password,
        options: { data: { name: input.name.trim(), nickname: input.nickname.trim() || input.name.trim() }, emailRedirectTo: publicUrl() } })
      if (error) return { error: authErrorMessage(error) }
      const outcome = signupOutcome(data)
      if (outcome === 'exists') return { error: ALREADY_REGISTERED }
      return { next: outcome === 'signed_in' ? 'done' : 'verify', email }
    } catch { return { error: '인증 서버에 연결하지 못했습니다.' } }
  }, [])
  const verifySignup = useCallback(async (email: string, code: string) => {
    const token = code.replace(/\s/g, '')
    if (!/^\d{6}$/.test(token)) return '메일로 받은 6자리 숫자 코드를 입력해 주세요.'
    try {
      // 'email' covers sign-up confirmation codes; the session it returns signs the user in.
      const { error } = await getSupabaseClient().auth.verifyOtp({ email: email.trim().toLowerCase(), token, type: 'email' })
      return error ? authErrorMessage(error) : null
    } catch { return '인증 서버에 연결하지 못했습니다.' }
  }, [])
  const resendSignup = useCallback(async (email: string) => {
    try {
      const { error } = await getSupabaseClient().auth.resend({ type: 'signup', email: email.trim().toLowerCase(), options: { emailRedirectTo: publicUrl() } })
      return error ? authErrorMessage(error) : null
    } catch { return '인증 서버에 연결하지 못했습니다.' }
  }, [])
  const signOut = useCallback(async () => {
    const { error } = await getSupabaseClient().auth.signOut()
    if (error) { setAuthError(authErrorMessage(error)); throw error }
  }, [])
  const updateProfile = useCallback(async (patch: Pick<Account, 'name' | 'nickname' | 'email' | 'avatar'>) => {
    if (!user) return '로그인이 필요합니다.'
    if (!patch.name.trim()) return '이름을 입력해 주세요.'
    const invalid = emailError(patch.email)
    if (invalid) return invalid
    try {
      const { error } = await getSupabaseClient().auth.updateUser({
        ...(patch.email.trim().toLowerCase() !== user.email ? { email: patch.email.trim().toLowerCase() } : {}),
        data: { name: patch.name.trim(), nickname: patch.nickname.trim() || patch.name.trim(), avatar: patch.avatar } })
      if (error) return authErrorMessage(error)
      return patch.email.trim().toLowerCase() !== user.email ? '프로필을 저장했습니다. 이메일 변경은 확인 메일의 링크를 눌러 완료해 주세요.' : null
    } catch { return '프로필을 저장하지 못했습니다.' }
  }, [user])
  const changePassword = useCallback(async (current: string, next: string, confirm: string) => {
    if (!user) return '로그인이 필요합니다.'
    const invalid = passwordError(next)
    if (invalid) return invalid
    if (next !== confirm) return '비밀번호가 일치하지 않습니다.'
    if (!current) return '현재 비밀번호를 입력해 주세요.'
    try {
      const { error: check } = await getSupabaseClient().auth.signInWithPassword({ email: user.email, password: current })
      if (check) return '현재 비밀번호를 확인해 주세요.'
      const { error } = await getSupabaseClient().auth.updateUser({ password: next })
      return error ? authErrorMessage(error) : null
    } catch { return '비밀번호를 변경하지 못했습니다.' }
  }, [user])
  // The Edge Function revokes Google access, deletes the auth user (rows cascade) and its Storage files.
  // The same email can sign up again right away as a brand-new account; nothing of the old one is restored.
  const deleteAccount = useCallback(async () => {
    if (!user) return '로그인이 필요합니다.'
    try {
      const { data, error } = await getSupabaseClient().functions.invoke<{ userDeleted?: boolean; error?: string }>('delete-account', { body: { confirm: 'DELETE_ACCOUNT' } })
      if (error || !data || data.error) return data?.error ?? '계정을 삭제하지 못했습니다. 다시 시도해 주세요.'
    } catch { return '계정을 삭제하지 못했습니다. 다시 시도해 주세요.' }
    // The server session is gone with the user; only the local copy needs clearing.
    await getSupabaseClient().auth.signOut({ scope: 'local' }).catch(() => undefined)
    forgetAccountData(user.id)
    setUser(null)
  }, [user])
  return <SessionContext.Provider value={{ user, loading, authError, signIn, signInWithGoogle, signUp, verifySignup, resendSignup, signOut, updateProfile, changePassword,
    hasEmail: () => false, deleteAccount }}>{children}</SessionContext.Provider>
}
