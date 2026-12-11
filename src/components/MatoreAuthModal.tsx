import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  ExternalLink,
  Eye,
  EyeOff,
  Phone,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import { firebaseConfig } from '../config/searchConfig';
import { useFirebase } from '../context/FirebaseContext';
import {
  useMatoreAccount,
  type MatoreAccount,
} from '../context/MatoreAccountContext';
import {
  isLikelyExternalHost,
  isUnauthorizedDomainError,
} from '../services/firebase';

interface MatoreAuthModalProps {
  open: boolean;
  initialMode?: 'signin' | 'signup';
  onClose: () => void;
  onSuccess?: () => void;
}

type SignupStep = 1 | 2 | 3 | 4 | 5;

const GoogleColorLogo = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 48 48"
    className="w-4 h-4 shrink-0"
    aria-hidden="true"
  >
    <path
      fill="#EA4335"
      d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
    />
    <path
      fill="#4285F4"
      d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
    />
    <path
      fill="#FBBC05"
      d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
    />
    <path
      fill="#34A853"
      d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
    />
  </svg>
);

export const MatoreAuthModal: React.FC<MatoreAuthModalProps> = ({
  open,
  initialMode = 'signin',
  onClose,
  onSuccess,
}) => {
  const {
    user: googleUser,
    signIn: signInWithGoogle,
    verifyGoogleAccount,
  } = useFirebase();
  const { setMatoreSession } = useMatoreAccount();

  const [mode, setMode] = useState<'signin' | 'signup'>(initialMode);
  const [step, setStep] = useState<SignupStep>(1);

  // Sign-In state
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [showLoginPassword, setShowLoginPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Sign-Up state (Google-style multi-step)
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [dob, setDob] = useState('');
  const [gender, setGender] = useState('prefer_not_to_say');

  const [handle, setHandle] = useState('');
  const [domain, setDomain] = useState<'mtail.com' | 'mtail.con'>('mtail.com');
  const [handleChecking, setHandleChecking] = useState(false);
  const [handleAvailable, setHandleAvailable] = useState<boolean | null>(null);
  const [checkedAvailableEmail, setCheckedAvailableEmail] = useState<string | null>(
    null
  );
  const [handleMessage, setHandleMessage] = useState<string | null>(null);
  const [handleSuggestions, setHandleSuggestions] = useState<string[]>([]);

  const [recoveryPhone, setRecoveryPhone] = useState('');
  const [recoveryEmailInput, setRecoveryEmailInput] = useState('');
  const [verificationMethod, setVerificationMethod] = useState<'google' | 'direct'>(
    () => (isLikelyExternalHost() ? 'direct' : 'google')
  );
  const [verifiedEmail, setVerifiedEmail] = useState('');
  const [maskedContact, setMaskedContact] = useState('');
  const [verificationToken, setVerificationToken] = useState('');
  const [googleDomainBlocked, setGoogleDomainBlocked] = useState(false);

  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showSignupPassword, setShowSignupPassword] = useState(false);
  const [signupConflict, setSignupConflict] = useState(false);
  const submittingSignupRef = useRef(false);

  const todayIso = new Date().toISOString().split('T')[0];

  useEffect(() => {
    if (!open) return;
    setMode(initialMode);
    setStep(1);
    setError(null);
    setGoogleDomainBlocked(false);
    setFirstName('');
    setLastName('');
    setDob('');
    setGender('prefer_not_to_say');
    setHandle('');
    setDomain('mtail.com');
    setHandleChecking(false);
    setHandleAvailable(null);
    setCheckedAvailableEmail(null);
    setHandleMessage(null);
    setHandleSuggestions([]);
    setRecoveryPhone('');
    setRecoveryEmailInput('');
    setVerificationMethod(isLikelyExternalHost() ? 'direct' : 'google');
    setVerifiedEmail('');
    setMaskedContact('');
    setVerificationToken('');
    setPassword('');
    setConfirmPassword('');
    setSignupConflict(false);
    submittingSignupRef.current = false;
  }, [open, initialMode]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  // Live uniqueness check for @mtail.com / @mtail.con
  useEffect(() => {
    if (mode !== 'signup' || step !== 3) return;
    const cleaned = handle.trim().toLowerCase().split('@')[0];
    setHandleAvailable(null);
    setCheckedAvailableEmail(null);
    setHandleMessage(null);
    setHandleSuggestions([]);

    if (!cleaned) {
      setHandleChecking(false);
      return;
    }

    const candidateEmail = `${cleaned}@${domain}`;
    const controller = new AbortController();
    setHandleChecking(true);
    const timer = window.setTimeout(() => {
      fetch(
        `/api/accounts/check-handle?handle=${encodeURIComponent(
          cleaned
        )}&domain=${encodeURIComponent(domain)}`,
        { signal: controller.signal }
      )
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error('Check failed'))))
        .then(
          (data: {
            available?: boolean;
            reason?: string;
            suggestions?: string[];
          }) => {
            if (controller.signal.aborted) return;
            const ok = Boolean(data.available);
            setHandleAvailable(ok);
            setCheckedAvailableEmail(ok ? candidateEmail : null);
            setHandleMessage(data.reason || null);
            setHandleSuggestions(
              Array.isArray(data.suggestions) ? data.suggestions : []
            );
          }
        )
        .catch(() => {
          if (!controller.signal.aborted) {
            setHandleAvailable(null);
            setCheckedAvailableEmail(null);
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) setHandleChecking(false);
        });
    }, 240);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [handle, domain, mode, step]);

  if (!open) return null;

  const handleGoogleContinue = async () => {
    setError(null);
    setGoogleDomainBlocked(false);
    setLoading(true);
    try {
      await signInWithGoogle();
      onClose();
      onSuccess?.();
    } catch (err) {
      if (isUnauthorizedDomainError(err)) {
        setGoogleDomainBlocked(true);
      }
      const msg =
        err instanceof Error ? err.message : 'Google sign-in failed.';
      if (!msg.includes('popup-closed-by-user')) {
        setError(msg);
      }
    } finally {
      setLoading(false);
    }
  };

  const handleMatoreLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await fetch('/api/accounts/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mtailEmail: loginEmail,
          password: loginPassword,
        }),
      });
      const data = (await res.json()) as {
        token?: string;
        account?: MatoreAccount;
        error?: string;
      };
      if (!res.ok || !data.token || !data.account) {
        setError(data.error || 'Could not sign in.');
        return;
      }
      setMatoreSession(data.token, data.account);
      onClose();
      onSuccess?.();
    } catch {
      setError('Network error while signing in.');
    } finally {
      setLoading(false);
    }
  };

  const handleStep1Next = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!firstName.trim()) {
      setError('Enter your first name.');
      return;
    }
    setStep(2);
  };

  const handleStep2Next = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!dob) {
      setError('Please select your date of birth.');
      return;
    }
    const parsedDob = new Date(dob);
    const now = new Date();
    if (Number.isNaN(parsedDob.getTime()) || parsedDob > now) {
      setError('Please enter a valid date of birth.');
      return;
    }
    if (now.getFullYear() - parsedDob.getFullYear() > 120) {
      setError('Please enter a valid birth year.');
      return;
    }
    setStep(3);
  };

  const handleStep3Next = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const cleaned = handle.trim().toLowerCase().split('@')[0];
    if (!cleaned) {
      setError('Choose a username for your Matore Email.');
      return;
    }
    const candidateEmail = `${cleaned}@${domain}`;
    if (
      !handleChecking &&
      handleAvailable === true &&
      checkedAvailableEmail === candidateEmail
    ) {
      setStep(4);
      return;
    }

    setHandleChecking(true);
    try {
      const res = await fetch(
        `/api/accounts/check-handle?handle=${encodeURIComponent(
          cleaned
        )}&domain=${encodeURIComponent(domain)}`
      );
      if (!res.ok) {
        setError('Unable to verify username availability right now.');
        return;
      }
      const data = (await res.json()) as {
        available?: boolean;
        reason?: string;
        suggestions?: string[];
      };
      const ok = Boolean(data.available);
      setHandleAvailable(ok);
      setCheckedAvailableEmail(ok ? candidateEmail : null);
      setHandleMessage(data.reason || null);
      setHandleSuggestions(
        Array.isArray(data.suggestions) ? data.suggestions : []
      );
      if (!ok) {
        setError(data.reason || 'Please pick an available username.');
        return;
      }
      setStep(4);
    } catch {
      setHandleAvailable(null);
      setCheckedAvailableEmail(null);
      setError('Unable to verify username availability right now.');
    } finally {
      setHandleChecking(false);
    }
  };

  const completeGoogleVerification = async (targetUser: User) => {
    const cleanPhone = recoveryPhone.trim();
    if (cleanPhone) {
      const digits = cleanPhone.replace(/[\s\-().]/g, '');
      if (!/^\+?[0-9]{7,15}$/.test(digits)) {
        setError(
          'Please enter a valid phone number (7–15 digits) or leave it blank.'
        );
        return;
      }
    }

    const idToken = await targetUser.getIdToken(true);
    const res = await fetch('/api/auth/verify-google', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        firebaseIdToken: idToken,
        recoveryPhone: cleanPhone,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      verificationToken?: string;
      verifiedEmail?: string;
      maskedContact?: string;
      error?: string;
    };

    if (!res.ok || !data.ok || !data.verificationToken || !data.verifiedEmail) {
      setError(data.error || 'Could not verify your Google account.');
      return;
    }

    setVerificationToken(data.verificationToken);
    setVerifiedEmail(data.verifiedEmail);
    setMaskedContact(data.maskedContact || data.verifiedEmail);
    setStep(5);
  };

  const handleVerifyWithExistingGoogle = async () => {
    if (!googleUser) return;
    setError(null);
    setLoading(true);
    try {
      await completeGoogleVerification(googleUser);
    } catch (err) {
      if (isUnauthorizedDomainError(err)) {
        setVerificationMethod('direct');
      }
      setError(
        err instanceof Error ? err.message : 'Unable to verify Google account.'
      );
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyWithGooglePopup = async () => {
    setError(null);
    setLoading(true);
    try {
      const verifiedUser = await verifyGoogleAccount();
      await completeGoogleVerification(verifiedUser);
    } catch (err) {
      if (isUnauthorizedDomainError(err)) {
        setVerificationMethod('direct');
      }
      const msg =
        err instanceof Error ? err.message : 'Google verification failed.';
      if (!msg.includes('popup-closed-by-user')) {
        setError(msg);
      }
    } finally {
      setLoading(false);
    }
  };

  const handleDirectVerification = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const targetEmail = recoveryEmailInput.trim();
    const targetPhone = recoveryPhone.trim();

    if (!targetEmail && !targetPhone) {
      setError('Please provide a recovery email address or phone number.');
      return;
    }

    setLoading(true);
    try {
      const res = await fetch('/api/auth/verify-direct', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          recoveryType: targetEmail ? 'email' : 'phone',
          recoveryContact: targetEmail || targetPhone,
          recoveryPhone: targetPhone || undefined,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        verificationToken?: string;
        verifiedEmail?: string;
        recoveryContact?: string;
        maskedContact?: string;
        error?: string;
      };

      if (!res.ok || !data.ok || !data.verificationToken) {
        setError(
          data.error || 'Verification failed. Please check your contact information.'
        );
        return;
      }

      setVerificationToken(data.verificationToken);
      setVerifiedEmail(
        data.verifiedEmail || data.recoveryContact || targetEmail || targetPhone
      );
      setMaskedContact(data.maskedContact || targetEmail || targetPhone);
      setStep(5);
    } catch {
      setError('Network error during verification.');
    } finally {
      setLoading(false);
    }
  };

  const handleCompleteSignup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingSignupRef.current) return;
    setError(null);
    setSignupConflict(false);
    if (password.length < 8) {
      setError('Use 8 or more characters for your password.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    submittingSignupRef.current = true;
    setLoading(true);
    try {
      const cleanedHandle = handle.trim().toLowerCase().split('@')[0];
      const res = await fetch('/api/accounts/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          firstName: firstName.trim(),
          lastName: lastName.trim(),
          handle: cleanedHandle,
          domain,
          recoveryType: verifiedEmail.includes('@') ? 'email' : 'phone',
          recoveryContact: verifiedEmail,
          verificationToken,
          password,
          dob,
          gender,
        }),
      });
      const data = (await res.json()) as {
        token?: string;
        account?: MatoreAccount;
        error?: string;
      };
      if (!res.ok || !data.token || !data.account) {
        if (res.status === 409) {
          setSignupConflict(true);
          setHandleAvailable(false);
          setCheckedAvailableEmail(null);
        }
        setError(data.error || 'Could not create Matore Account.');
        return;
      }
      setMatoreSession(data.token, data.account);
      onClose();
      onSuccess?.();
    } catch {
      setError('Network error creating account.');
    } finally {
      submittingSignupRef.current = false;
      setLoading(false);
    }
  };

  const passwordStrength =
    password.length >= 12 && /[A-Z]/.test(password) && /[0-9]/.test(password)
      ? 'Strong'
      : password.length >= 8
      ? 'Fair'
      : password.length > 0
      ? 'Too short'
      : '';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-[2px] p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="matore-auth-title"
    >
      <div
        className="w-full max-w-[460px] bg-white dark:bg-[#13161C] border border-zinc-200 dark:border-zinc-800 rounded-2xl shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-6 pt-5 pb-3">
          <div className="flex items-center gap-2">
            {mode === 'signup' && step > 1 && (
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setStep((prev) =>
                    prev > 1 ? ((prev - 1) as SignupStep) : 1
                  );
                }}
                aria-label="Previous step"
                className="w-8 h-8 -ml-2 rounded-full flex items-center justify-center text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800"
              >
                <ArrowLeft className="w-4 h-4" />
              </button>
            )}
            <span className="font-display text-lg font-bold tracking-tight text-zinc-900 dark:text-zinc-100">
              Matore<span className="text-blue-600 dark:text-blue-400">.</span>
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close sign in dialog"
            className="w-8 h-8 rounded-full flex items-center justify-center text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-6 pb-6 pt-1">
          {mode === 'signin' ? (
            <div className="space-y-5">
              <div>
                <h2
                  id="matore-auth-title"
                  className="font-display text-2xl font-semibold text-zinc-900 dark:text-zinc-100"
                >
                  Sign in
                </h2>
                <p className="text-sm text-zinc-500 dark:text-zinc-400 mt-1">
                  Use your Matore Account (@mtail.com / @mtail.con) or Google
                </p>
              </div>

              {(() => {
                const externalHost = isLikelyExternalHost();
                const firebaseAuthSettingsUrl = `https://console.firebase.google.com/project/${firebaseConfig.projectId}/authentication/settings`;

                const googleButton = (
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => void handleGoogleContinue()}
                    className="w-full h-11 px-4 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-[#0B0D11] hover:bg-zinc-50 dark:hover:bg-zinc-900 text-sm font-medium text-zinc-800 dark:text-zinc-100 flex items-center justify-center gap-2.5 transition-colors"
                  >
                    <GoogleColorLogo />
                    <span>Continue with Google</span>
                  </button>
                );

                const mtailForm = (
                  <form
                    onSubmit={(e) => void handleMatoreLogin(e)}
                    className="space-y-3.5"
                  >
                    <div className="space-y-1">
                      <label
                        htmlFor="mtail-login-email"
                        className="text-xs font-medium text-zinc-700 dark:text-zinc-300"
                      >
                        Matore Email
                      </label>
                      <input
                        id="mtail-login-email"
                        type="text"
                        required
                        value={loginEmail}
                        onChange={(e) => setLoginEmail(e.target.value)}
                        placeholder="name@mtail.com or name@mtail.con"
                        className="w-full h-11 px-3.5 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-[#0B0D11] text-sm text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-500/40"
                      />
                    </div>

                    <div className="space-y-1">
                      <label
                        htmlFor="mtail-login-pass"
                        className="text-xs font-medium text-zinc-700 dark:text-zinc-300"
                      >
                        Password
                      </label>
                      <div className="relative">
                        <input
                          id="mtail-login-pass"
                          type={showLoginPassword ? 'text' : 'password'}
                          required
                          value={loginPassword}
                          onChange={(e) => setLoginPassword(e.target.value)}
                          placeholder="Enter your password"
                          className="w-full h-11 pl-3.5 pr-10 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-[#0B0D11] text-sm text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-500/40"
                        />
                        <button
                          type="button"
                          onClick={() => setShowLoginPassword((p) => !p)}
                          aria-label={
                            showLoginPassword ? 'Hide password' : 'Show password'
                          }
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 p-1"
                        >
                          {showLoginPassword ? (
                            <EyeOff className="w-4 h-4" />
                          ) : (
                            <Eye className="w-4 h-4" />
                          )}
                        </button>
                      </div>
                    </div>

                    {error && (
                      <div
                        className="rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 px-3 py-2.5 space-y-2"
                        role="alert"
                      >
                        <p className="text-xs text-red-700 dark:text-red-300 leading-relaxed">
                          {error}
                        </p>
                        {googleDomainBlocked && (
                          <div className="flex flex-col items-start gap-1.5 pt-0.5">
                            <button
                              type="button"
                              onClick={() => {
                                setError(null);
                                setGoogleDomainBlocked(false);
                                setStep(1);
                                setMode('signup');
                              }}
                              className="text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline text-left"
                            >
                              Create a Matore Account (@mtail.com / @mtail.con) instead →
                            </button>
                            <a
                              href={firebaseAuthSettingsUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:text-blue-600 dark:hover:text-blue-400 hover:underline"
                            >
                              <span>Open Firebase Authorized Domains</span>
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          </div>
                        )}
                      </div>
                    )}

                    <div className="flex items-center justify-between pt-2">
                      <button
                        type="button"
                        onClick={() => {
                          setError(null);
                          setGoogleDomainBlocked(false);
                          setStep(1);
                          setMode('signup');
                        }}
                        className="text-sm font-medium text-blue-600 dark:text-blue-400 hover:underline"
                      >
                        Create Matore Account
                      </button>

                      <button
                        type="submit"
                        disabled={loading}
                        className="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold transition-colors disabled:opacity-60"
                      >
                        {loading ? 'Signing in...' : 'Sign in'}
                      </button>
                    </div>
                  </form>
                );

                return externalHost ? (
                  <>
                    {mtailForm}
                    <div className="relative flex items-center">
                      <div className="flex-grow border-t border-zinc-200 dark:border-zinc-800" />
                      <span className="mx-3 text-xs text-zinc-400">or with Google</span>
                      <div className="flex-grow border-t border-zinc-200 dark:border-zinc-800" />
                    </div>
                    {googleButton}
                  </>
                ) : (
                  <>
                    {googleButton}
                    <div className="relative flex items-center">
                      <div className="flex-grow border-t border-zinc-200 dark:border-zinc-800" />
                      <span className="mx-3 text-xs text-zinc-400">or with Mtail</span>
                      <div className="flex-grow border-t border-zinc-200 dark:border-zinc-800" />
                    </div>
                    {mtailForm}
                  </>
                );
              })()}
            </div>
          ) : (
            /* GOOGLE-STYLE MULTI-STEP SIGN UP */
            <div className="space-y-5">
              <div className="flex items-center justify-between">
                <div>
                  <h2
                    id="matore-auth-title"
                    className="font-display text-xl font-semibold text-zinc-900 dark:text-zinc-100"
                  >
                    {step === 1 && 'Create a Matore Account'}
                    {step === 2 && 'Basic information'}
                    {step === 3 && 'Choose your Mtail address'}
                    {step === 4 && "Confirm you're you"}
                    {step === 5 && 'Create a strong password'}
                  </h2>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5 tabular-nums">
                    Step {step} of 5
                  </p>
                </div>
              </div>

              {step === 1 && (
                <form onSubmit={handleStep1Next} className="space-y-4">
                  <p className="text-sm text-zinc-600 dark:text-zinc-400">
                    Enter your name as you want it displayed in Matore & Mtail
                    emails.
                  </p>
                  <div className="space-y-3">
                    <input
                      type="text"
                      required
                      value={firstName}
                      onChange={(e) => setFirstName(e.target.value)}
                      placeholder="First name"
                      className="w-full h-11 px-3.5 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-[#0B0D11] text-sm"
                    />
                    <input
                      type="text"
                      value={lastName}
                      onChange={(e) => setLastName(e.target.value)}
                      placeholder="Last name (optional)"
                      className="w-full h-11 px-3.5 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-[#0B0D11] text-sm"
                    />
                  </div>
                  {error && (
                    <p className="text-xs text-red-600 dark:text-red-400">
                      {error}
                    </p>
                  )}
                  <div className="flex items-center justify-between pt-2">
                    <button
                      type="button"
                      onClick={() => {
                        setError(null);
                        setMode('signin');
                      }}
                      className="text-sm font-medium text-blue-600 dark:text-blue-400 hover:underline"
                    >
                      Sign in instead
                    </button>
                    <button
                      type="submit"
                      className="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold"
                    >
                      Next
                    </button>
                  </div>
                </form>
              )}

              {step === 2 && (
                <form onSubmit={handleStep2Next} className="space-y-4">
                  <p className="text-sm text-zinc-600 dark:text-zinc-400">
                    Enter your birthday and gender.
                  </p>
                  <div className="space-y-3">
                    <div className="space-y-1">
                      <label className="text-xs font-medium text-zinc-600 dark:text-zinc-400">
                        Date of birth
                      </label>
                      <input
                        type="date"
                        required
                        max={todayIso}
                        value={dob}
                        onChange={(e) => setDob(e.target.value)}
                        className="w-full h-11 px-3.5 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-[#0B0D11] text-sm"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-medium text-zinc-600 dark:text-zinc-400">
                        Gender
                      </label>
                      <select
                        value={gender}
                        onChange={(e) => setGender(e.target.value)}
                        className="w-full h-11 px-3.5 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-[#0B0D11] text-sm"
                      >
                        <option value="female">Female</option>
                        <option value="male">Male</option>
                        <option value="other">Rather not say / Custom</option>
                        <option value="prefer_not_to_say">
                          Prefer not to say
                        </option>
                      </select>
                    </div>
                  </div>
                  {error && (
                    <p className="text-xs text-red-600 dark:text-red-400">
                      {error}
                    </p>
                  )}
                  <div className="flex justify-end pt-2">
                    <button
                      type="submit"
                      className="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold"
                    >
                      Next
                    </button>
                  </div>
                </form>
              )}

              {step === 3 && (
                <form
                  onSubmit={(e) => void handleStep3Next(e)}
                  className="space-y-4"
                >
                  <p className="text-sm text-zinc-600 dark:text-zinc-400">
                    Pick a unique username with{' '}
                    <span className="font-mono">@mtail.com</span> or{' '}
                    <span className="font-mono">@mtail.con</span>.
                  </p>

                  <div className="flex items-center gap-1 p-1 rounded-xl bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800">
                    {(['mtail.com', 'mtail.con'] as const).map((dom) => (
                      <button
                        key={dom}
                        type="button"
                        onClick={() => {
                          setDomain(dom);
                          setHandleAvailable(null);
                          setCheckedAvailableEmail(null);
                          setHandleMessage(null);
                          setHandleSuggestions([]);
                          setError(null);
                        }}
                        className={`flex-1 py-1.5 text-xs font-mono font-medium rounded-lg transition-colors ${
                          domain === dom
                            ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs'
                            : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200'
                        }`}
                      >
                        @{dom}
                      </button>
                    ))}
                  </div>

                  <div className="flex items-center rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-[#0B0D11] overflow-hidden focus-within:ring-2 focus-within:ring-blue-500/40">
                    <input
                      type="text"
                      required
                      value={handle}
                      onChange={(e) => {
                        const raw = e.target.value.replace(/\s+/g, '').toLowerCase();
                        if (raw.endsWith('@mtail.con')) {
                          setDomain('mtail.con');
                        } else if (raw.endsWith('@mtail.com')) {
                          setDomain('mtail.com');
                        }
                        const cleaned = raw.split('@')[0];
                        setHandle(cleaned);
                        setHandleAvailable(null);
                        setCheckedAvailableEmail(null);
                        setHandleMessage(null);
                        setHandleSuggestions([]);
                        if (error) setError(null);
                      }}
                      placeholder="username"
                      className="flex-1 h-11 px-3.5 bg-transparent text-sm font-mono focus:outline-none"
                    />
                    <span className="px-3 text-sm font-mono text-zinc-500 dark:text-zinc-400 border-l border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 h-11 flex items-center">
                      @{domain}
                    </span>
                  </div>

                  {handleChecking ? (
                    <p className="text-xs text-zinc-500">
                      Checking availability...
                    </p>
                  ) : handleAvailable === true &&
                    checkedAvailableEmail ===
                      `${handle.trim().toLowerCase().split('@')[0]}@${domain}` ? (
                    <p className="text-xs text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5">
                      <Check className="w-3.5 h-3.5" />
                      <span>
                        {handle.trim().toLowerCase().split('@')[0]}@{domain} is available
                      </span>
                    </p>
                  ) : handleAvailable === false ? (
                    <div className="space-y-1.5">
                      <p className="text-xs text-red-600 dark:text-red-400">
                        {handleMessage}
                      </p>
                      {handleSuggestions.length > 0 && (
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="text-zinc-500">Available:</span>
                          {handleSuggestions.map((sug) => (
                            <button
                              key={sug}
                              type="button"
                              onClick={() => {
                                setHandle(sug);
                                setHandleAvailable(null);
                                setCheckedAvailableEmail(null);
                                setError(null);
                              }}
                              className="font-mono text-blue-600 dark:text-blue-400 hover:underline"
                            >
                              {sug}@{domain}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  ) : null}

                  {error && (
                    <p className="text-xs text-red-600 dark:text-red-400">
                      {error}
                    </p>
                  )}

                  <div className="flex justify-end pt-2">
                    <button
                      type="submit"
                      disabled={handleChecking || handleAvailable === false}
                      className="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold disabled:opacity-50"
                    >
                      Next
                    </button>
                  </div>
                </form>
              )}

              {step === 4 && (
                <div className="space-y-4">
                  <p className="text-sm text-zinc-600 dark:text-zinc-400 leading-relaxed">
                    Verify your identity via Google or with your recovery email / phone.
                  </p>

                  <div className="flex items-center gap-1 p-1 rounded-xl bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800">
                    <button
                      type="button"
                      onClick={() => {
                        setVerificationMethod('google');
                        setError(null);
                      }}
                      className={`flex-1 py-1.5 text-xs font-medium rounded-lg transition-colors flex items-center justify-center gap-1.5 ${
                        verificationMethod === 'google'
                          ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs font-semibold'
                          : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200'
                      }`}
                    >
                      <GoogleColorLogo />
                      <span>Google Account</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setVerificationMethod('direct');
                        setError(null);
                      }}
                      className={`flex-1 py-1.5 text-xs font-medium rounded-lg transition-colors flex items-center justify-center gap-1.5 ${
                        verificationMethod === 'direct'
                          ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs font-semibold'
                          : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200'
                      }`}
                    >
                      <ShieldCheck className="w-3.5 h-3.5 text-blue-500" />
                      <span>Email or Phone</span>
                    </button>
                  </div>

                  {verificationMethod === 'google' ? (
                    <div className="space-y-3.5">
                      <div className="space-y-1.5">
                        <label
                          htmlFor="recovery-phone"
                          className="text-xs font-medium text-zinc-600 dark:text-zinc-400 flex items-center gap-1.5"
                        >
                          <Phone className="w-3.5 h-3.5" />
                          <span>Recovery phone number (optional)</span>
                        </label>
                        <input
                          id="recovery-phone"
                          type="tel"
                          value={recoveryPhone}
                          onChange={(e) => {
                            setRecoveryPhone(e.target.value);
                            if (error) setError(null);
                          }}
                          placeholder="+8801XXXXXXXXX"
                          className="w-full h-11 px-3.5 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-[#0B0D11] text-sm"
                        />
                      </div>

                      <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/50 p-4 space-y-2.5">
                        {googleUser?.email ? (
                          <>
                            <button
                              type="button"
                              disabled={loading}
                              onClick={() => void handleVerifyWithExistingGoogle()}
                              className="w-full h-11 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold flex items-center justify-center gap-2.5 transition-colors disabled:opacity-60"
                            >
                              <span className="w-6 h-6 rounded-full bg-white flex items-center justify-center shrink-0">
                                <GoogleColorLogo />
                              </span>
                              <span className="truncate">
                                {loading
                                  ? 'Verifying...'
                                  : `Continue & Verify as ${googleUser.email}`}
                              </span>
                            </button>

                            <button
                              type="button"
                              disabled={loading}
                              onClick={() => void handleVerifyWithGooglePopup()}
                              className="w-full h-10 px-4 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-[#0B0D11] hover:bg-zinc-50 dark:hover:bg-zinc-900 text-xs font-medium text-zinc-700 dark:text-zinc-200 flex items-center justify-center gap-2 transition-colors disabled:opacity-60"
                            >
                              <GoogleColorLogo />
                              <span>Use another Google account</span>
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            disabled={loading}
                            onClick={() => void handleVerifyWithGooglePopup()}
                            className="w-full h-11 px-4 rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-[#0B0D11] hover:bg-zinc-50 dark:hover:bg-zinc-900 text-sm font-semibold text-zinc-800 dark:text-zinc-100 flex items-center justify-center gap-2.5 transition-colors disabled:opacity-60"
                          >
                            <GoogleColorLogo />
                            <span>
                              {loading
                                ? 'Verifying with Google...'
                                : 'Verify with Google'}
                            </span>
                          </button>
                        )}

                        <p className="text-[11px] text-zinc-500 dark:text-zinc-400 text-center">
                          Instant verification via Google sign-in — no email code required.
                        </p>
                      </div>
                    </div>
                  ) : (
                    <form
                      onSubmit={(e) => void handleDirectVerification(e)}
                      className="space-y-3.5"
                    >
                      <div className="space-y-1.5">
                        <label
                          htmlFor="direct-recovery-email"
                          className="text-xs font-medium text-zinc-600 dark:text-zinc-400"
                        >
                          Recovery email address
                        </label>
                        <input
                          id="direct-recovery-email"
                          type="email"
                          value={recoveryEmailInput}
                          onChange={(e) => {
                            setRecoveryEmailInput(e.target.value);
                            if (error) setError(null);
                          }}
                          placeholder="example@gmail.com"
                          className="w-full h-11 px-3.5 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-[#0B0D11] text-sm"
                        />
                      </div>

                      <div className="space-y-1.5">
                        <label
                          htmlFor="direct-recovery-phone"
                          className="text-xs font-medium text-zinc-600 dark:text-zinc-400 flex items-center gap-1.5"
                        >
                          <Phone className="w-3.5 h-3.5" />
                          <span>Recovery phone number (optional)</span>
                        </label>
                        <input
                          id="direct-recovery-phone"
                          type="tel"
                          value={recoveryPhone}
                          onChange={(e) => {
                            setRecoveryPhone(e.target.value);
                            if (error) setError(null);
                          }}
                          placeholder="+8801XXXXXXXXX"
                          className="w-full h-11 px-3.5 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-[#0B0D11] text-sm"
                        />
                      </div>

                      <div className="flex justify-end pt-1">
                        <button
                          type="submit"
                          disabled={
                            loading ||
                            (!recoveryEmailInput.trim() && !recoveryPhone.trim())
                          }
                          className="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold transition-colors disabled:opacity-50"
                        >
                          {loading ? 'Verifying...' : 'Verify & Continue'}
                        </button>
                      </div>
                    </form>
                  )}

                  {error && (
                    <p
                      className="text-xs text-red-600 dark:text-red-400"
                      role="alert"
                    >
                      {error}
                    </p>
                  )}
                </div>
              )}

              {step === 5 && (
                <form
                  onSubmit={(e) => void handleCompleteSignup(e)}
                  className="space-y-4"
                >
                  <div className="flex items-center gap-2 text-xs text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/50 rounded-xl px-3 py-2">
                    <ShieldCheck className="w-4 h-4 shrink-0" />
                    <span>
                      Verified {maskedContact || verifiedEmail} · Creating{' '}
                      <strong className="font-mono">
                        {handle.trim().toLowerCase()}@{domain}
                      </strong>
                    </span>
                  </div>

                  <div className="space-y-3">
                    <div className="relative">
                      <input
                        type={showSignupPassword ? 'text' : 'password'}
                        required
                        minLength={8}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="Password (8+ characters)"
                        className="w-full h-11 pl-3.5 pr-10 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-[#0B0D11] text-sm"
                      />
                      <button
                        type="button"
                        onClick={() => setShowSignupPassword((p) => !p)}
                        aria-label={
                          showSignupPassword ? 'Hide password' : 'Show password'
                        }
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400 p-1"
                      >
                        {showSignupPassword ? (
                          <EyeOff className="w-4 h-4" />
                        ) : (
                          <Eye className="w-4 h-4" />
                        )}
                      </button>
                    </div>

                    <input
                      type={showSignupPassword ? 'text' : 'password'}
                      required
                      minLength={8}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="Confirm password"
                      className="w-full h-11 px-3.5 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-[#0B0D11] text-sm"
                    />

                    {passwordStrength && (
                      <p className="text-xs text-zinc-500 dark:text-zinc-400">
                        Password strength:{' '}
                        <span className="font-medium">{passwordStrength}</span>
                      </p>
                    )}
                  </div>

                  {error && (
                    <div className="space-y-1.5">
                      <p className="text-xs text-red-600 dark:text-red-400">
                        {error}
                      </p>
                      {signupConflict && (
                        <button
                          type="button"
                          onClick={() => {
                            setError(null);
                            setSignupConflict(false);
                            setStep(3);
                          }}
                          className="text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline"
                        >
                          Choose a different Mtail username →
                        </button>
                      )}
                    </div>
                  )}

                  <div className="flex justify-end pt-2">
                    <button
                      type="submit"
                      disabled={loading}
                      className="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold disabled:opacity-60"
                    >
                      {loading ? 'Creating Account...' : 'Create Account'}
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
