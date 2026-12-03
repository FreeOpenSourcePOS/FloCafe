'use client';

import { useState, useEffect, Suspense, useCallback } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations, type AppConfig } from 'use-intl';
import { getLandingPage, resolveSafeRedirect } from '@/components/layout/AuthGuard';
import { useAuthStore, StorageUnavailableError } from '@/store/auth';
import { parseLoginFailure } from '@/lib/login-errors';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent } from '@/components/ui/card';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import toast from 'react-hot-toast';
import {
  Delete,
  Eye,
  EyeOff,
  KeyRound,
  LifeBuoy,
  Mail,
  MessageCircle,
  Ticket,
  UserCheck,
} from 'lucide-react';
import { ROLE_LABEL_KEYS } from '@/lib/i18n-enums';
import {
  SupportTicketForm,
  PRE_LOGIN_SUPPORT_ENDPOINTS,
} from '@/components/support/SupportTicketForm';

interface PinPickerUser {
  id: string;
  name: string;
  role: string;
}

const WHATSAPP_COMMUNITY_URL = 'https://chat.whatsapp.com/LxHobzv6d2X81NzrVfMjzo?mode=gi_t';
const SETUP_STATUS_MAX_RETRIES = 2;
const SETUP_STATUS_RETRY_DELAY_MS = 400;

// Backend enum → leaf key maps for the tenant picker.
type BusinessTypeKey = keyof AppConfig['Messages']['businessType'];

const BUSINESS_TYPE_LEAF_KEYS: Record<string, BusinessTypeKey> = {
  restaurant: 'restaurant',
};

function LoginContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { login, pinLogin, selectTenant, user, tenants, currentTenant, loadFromStorage } =
    useAuthStore();
  const t = useTranslations('auth');
  const tStaff = useTranslations('staff');
  const tCommon = useTranslations('common');
  const tBusinessType = useTranslations('businessType');

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(false);
  const [loading, setLoading] = useState(false);
  const [dbError, setDbError] = useState<string | null>(null);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [ticketDialogOpen, setTicketDialogOpen] = useState(false);
  const [pinUsers, setPinUsers] = useState<PinPickerUser[]>([]);
  const [selectedPinUser, setSelectedPinUser] = useState<PinPickerUser | null>(null);
  const [pin, setPin] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);
  const [signInMode, setSignInMode] = useState<'pin' | 'password' | null>(null);
  const tSupport = useTranslations('support');

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const checkSetupStatus = (attempt: number) => {
      fetch('/api/auth/setup/status', { signal: controller.signal })
        .then((r) => {
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          return r.json();
        })
        .then((data) => {
          if (active && data?.needsSetup) router.replace('/setup');
        })
        .catch((err) => {
          if (
            !active ||
            (err instanceof Error && (err.name === 'CanceledError' || err.name === 'AbortError'))
          )
            return;
          if (attempt < SETUP_STATUS_MAX_RETRIES) {
            retryTimer = setTimeout(() => {
              if (active) checkSetupStatus(attempt + 1);
            }, SETUP_STATUS_RETRY_DELAY_MS);
          }
        });
    };

    checkSetupStatus(0);

    fetch('/api/health')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (active && data && data.status !== 'ok') {
          setDbError(data.db || t('dbErrorPrefix'));
        }
      })
      .catch(() => {});

    fetch('/api/auth/pin-users')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (active && Array.isArray(data?.users)) {
          setPinUsers(data.users);
        }
      })
      .catch(() => {});

    return () => {
      active = false;
      if (retryTimer !== null) clearTimeout(retryTimer);
      controller.abort();
    };
  }, [router, t]);

  useEffect(() => {
    loadFromStorage();
  }, [loadFromStorage]);

  const handleTenantSelect = useCallback(
    async (tenantId: number) => {
      setLoading(true);
      try {
        await selectTenant(tenantId);
        // useEffect on currentTenant will handle the redirect
      } catch {
        toast.error(t('selectBusinessFailed'));
      } finally {
        setLoading(false);
      }
    },
    [selectTenant, t],
  );

  useEffect(() => {
    // Navigate to landing page once user and tenant are selected (auto-selection handled in auth store).
    if (user && currentTenant) {
      router.push(
        resolveSafeRedirect(searchParams.get('redirect')) ?? getLandingPage(currentTenant),
      );
    }
  }, [user, currentTenant, router, searchParams]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setLoginError(null);
    try {
      await login(email, password, rememberMe);
      toast.success(t('signInSuccess'));
    } catch (err: unknown) {
      if (err instanceof StorageUnavailableError) {
        // Server login succeeded but the session could not be persisted.
        setLoginError(t('storageUnavailable'));
      } else {
        const failure = parseLoginFailure(err);
        if (failure.status === 401) {
          const remaining = failure.attemptsRemaining;
          if (remaining === 0) {
            // Just got locked out
            const mins = failure.lockoutMinutes ?? 15;
            setLoginError(t('lockedOut', { minutes: mins }));
          } else if (typeof remaining === 'number' && remaining < 4) {
            // Warn only when getting close (≤ 4 remaining to avoid noise on first attempt)
            setLoginError(
              t('invalidCredentials') + ' ' + t('attemptsRemaining', { count: remaining }),
            );
          } else {
            setLoginError(t('invalidCredentials'));
          }
        } else if (failure.status === 429) {
          // Middleware-level lockout (authRateLimit window exhausted)
          setLoginError(t('lockedOut', { minutes: 15 }));
        } else if (failure.status === undefined) {
          // No HTTP response at all: the server was unreachable (network).
          setLoginError(t('connectionFailed'));
        } else {
          // Other server-side failures belong under the database/setup banner.
          setDbError(t('loginFailed'));
        }
      }
    } finally {
      setLoading(false);
    }
  };

  const handlePinLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPinUser || pin.length < 4) return;
    setLoading(true);
    setPinError(null);
    try {
      await pinLogin(selectedPinUser.id, pin, rememberMe);
      toast.success(t('signInSuccess'));
    } catch (err: unknown) {
      if (err instanceof StorageUnavailableError) {
        setPinError(t('storageUnavailable'));
      } else {
        const failure = parseLoginFailure(err);
        if (failure.status === 401) {
          const remaining = failure.attemptsRemaining;
          if (remaining === 0) {
            const mins = failure.lockoutMinutes ?? 15;
            setPinError(t('lockedOut', { minutes: mins }));
          } else if (typeof remaining === 'number' && remaining < 4) {
            setPinError(
              t('invalidCredentials') + ' ' + t('attemptsRemaining', { count: remaining }),
            );
          } else {
            setPinError(t('invalidCredentials'));
          }
        } else if (failure.status === 429) {
          const mins = failure.lockoutMinutes ?? 15;
          setPinError(t('lockedOut', { minutes: mins }));
        } else if (failure.status === undefined) {
          setPinError(t('connectionFailed'));
        } else {
          setPinError(t('loginFailed'));
        }
      }
      setPin('');
    } finally {
      setLoading(false);
    }
  };

  const shouldShowTenantSelect = !!(
    user &&
    (tenants.length > 1 || searchParams.get('select_tenant') === 'true')
  );

  if (shouldShowTenantSelect) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background px-4">
        <div className="w-full max-w-md">
          <Card>
            <CardContent className="pt-6">
              <h2 className="text-2xl font-bold mb-2">{t('selectBusiness')}</h2>
              <p className="text-muted-foreground text-sm mb-6">{t('selectBusinessHint')}</p>
              <div className="space-y-3">
                {tenants.map((tenant) => {
                  const businessTypeKey = tenant.business_type
                    ? BUSINESS_TYPE_LEAF_KEYS[tenant.business_type]
                    : undefined;
                  const roleKey = tenant.role ? ROLE_LABEL_KEYS[tenant.role] : undefined;
                  return (
                    <button
                      key={tenant.id}
                      onClick={() => handleTenantSelect(tenant.id)}
                      disabled={loading}
                      className="w-full text-start p-4 border rounded-lg hover:border-primary hover:bg-accent transition-colors group"
                    >
                      <div className="font-semibold group-hover:text-primary">
                        {tenant.business_name}
                      </div>
                      <div className="text-sm text-muted-foreground mt-0.5">
                        {businessTypeKey
                          ? tBusinessType(businessTypeKey)
                          : (tenant.business_type ?? '')}{' '}
                        &middot; {roleKey ? tStaff(roleKey) : (tenant.role ?? '')}
                      </div>
                    </button>
                  );
                })}
              </div>
            </CardContent>
          </Card>
        </div>
      </div>
    );
  }

  const activeSignInMode =
    pinUsers.length > 0 && (signInMode ?? 'pin') === 'pin' && !email && !password
      ? 'pin'
      : 'password';

  return (
    <div className="min-h-screen flex items-center justify-center bg-background px-4">
      <div className="w-full max-w-md">
        <div className="text-center mb-6">
          <img
            src="/brand-logo.png"
            alt="Comida a la Vista"
            width={320}
            height={183}
            className="brand-logo mx-auto mb-3 h-auto w-80 max-w-full"
          />
          <p className="text-muted-foreground mt-2">{t('signInTitle')}</p>
        </div>
        {dbError && (
          <div className="mb-4 rounded-lg border border-destructive/50 bg-destructive/10 px-4 py-3 text-sm text-destructive">
            <strong>{t('dbErrorPrefix')}</strong> {dbError}
          </div>
        )}
        {pinUsers.length > 0 && (
          <div
            role="tablist"
            data-testid="signin-mode-toggle"
            className="mb-4 grid grid-cols-2 gap-1 rounded-lg border border-border bg-muted/60 p-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeSignInMode === 'pin'}
              data-testid="signin-mode-pin"
              onClick={() => {
                setSignInMode('pin');
                setEmail('');
                setPassword('');
                setLoginError(null);
              }}
              className={`flex items-center justify-center gap-1.5 rounded-md py-2 px-3 text-sm font-medium transition-colors ${
                activeSignInMode === 'pin'
                  ? 'bg-card text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <KeyRound className="size-4 shrink-0" />
              <span className="truncate">{t('quickSwitchTitle')}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeSignInMode === 'password'}
              data-testid="signin-mode-password"
              onClick={() => {
                setSignInMode('password');
                setSelectedPinUser(null);
                setPin('');
                setPinError(null);
              }}
              className={`flex items-center justify-center gap-1.5 rounded-md py-2 px-3 text-sm font-medium transition-colors ${
                activeSignInMode === 'password'
                  ? 'bg-card text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <Mail className="size-4 shrink-0" />
              <span className="truncate">{t('password')}</span>
            </button>
          </div>
        )}
        {activeSignInMode === 'pin' ? (
          <Card data-testid="pin-user-picker">
            <CardContent className="pt-5">
              <div className="flex items-center justify-between gap-2 mb-3">
                <div>
                  <h2 className="text-base font-semibold text-foreground flex items-center gap-1.5">
                    <KeyRound className="size-4 text-primary" />
                    {t('quickSwitchTitle')}
                  </h2>
                  <p className="text-xs text-muted-foreground mt-0.5">{t('quickSwitchSubtitle')}</p>
                </div>
              </div>
              {selectedPinUser ? (
                <form onSubmit={handlePinLogin} data-testid="pin-login-form" className="space-y-3">
                  <div className="flex items-center justify-between rounded-lg border border-primary/40 bg-primary/5 px-3 py-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <UserCheck className="size-4 text-primary shrink-0" />
                      <span className="font-semibold text-sm truncate text-foreground">
                        {selectedPinUser.name}
                      </span>
                    </div>
                    <span className="text-xs px-2 py-0.5 rounded-full bg-muted text-muted-foreground capitalize shrink-0">
                      {ROLE_LABEL_KEYS[selectedPinUser.role]
                        ? tStaff(ROLE_LABEL_KEYS[selectedPinUser.role])
                        : selectedPinUser.role}
                    </span>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="pin-login-input">
                      {t('enterPinFor', { name: selectedPinUser.name })}
                    </Label>
                    <Input
                      id="pin-login-input"
                      data-testid="pin-login-input"
                      type="password"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      maxLength={6}
                      autoComplete="off"
                      autoFocus
                      dir="ltr"
                      value={pin}
                      onChange={(e) => {
                        setPin(e.target.value.replace(/\D/g, '').slice(0, 6));
                        if (pinError) setPinError(null);
                      }}
                      placeholder="••••"
                      className="text-center tracking-widest text-lg font-mono"
                    />
                  </div>
                  <div className="grid grid-cols-3 gap-2" dir="ltr">
                    {(['1', '2', '3', '4', '5', '6', '7', '8', '9'] as const).map((digit) => (
                      <Button
                        key={digit}
                        type="button"
                        variant="outline"
                        data-testid={`pin-pad-digit-${digit}`}
                        onClick={() => {
                          setPin((prev) => (prev.length < 6 ? prev + digit : prev));
                          if (pinError) setPinError(null);
                        }}
                        className="h-11 text-base font-semibold tabular-nums"
                      >
                        {digit}
                      </Button>
                    ))}
                    <Button
                      type="button"
                      variant="outline"
                      data-testid="pin-pad-clear"
                      onClick={() => {
                        setPin('');
                        setPinError(null);
                      }}
                      className="h-11 text-xs font-medium"
                    >
                      {tCommon('clear')}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      data-testid="pin-pad-digit-0"
                      onClick={() => {
                        setPin((prev) => (prev.length < 6 ? prev + '0' : prev));
                        if (pinError) setPinError(null);
                      }}
                      className="h-11 text-base font-semibold tabular-nums"
                    >
                      0
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      data-testid="pin-pad-backspace"
                      aria-label={tCommon('delete')}
                      onClick={() => {
                        setPin((prev) => prev.slice(0, -1));
                        if (pinError) setPinError(null);
                      }}
                      className="h-11"
                    >
                      <Delete className="size-4" />
                    </Button>
                  </div>
                  {pinError && (
                    <p
                      data-testid="pin-login-error"
                      className="text-sm text-destructive text-center"
                    >
                      {pinError}
                    </p>
                  )}
                  <div className="flex gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      data-testid="pin-login-cancel"
                      onClick={() => {
                        setSelectedPinUser(null);
                        setPin('');
                        setPinError(null);
                      }}
                      className="flex-1"
                    >
                      {tCommon('cancel')}
                    </Button>
                    <Button
                      type="submit"
                      data-testid="pin-login-submit"
                      disabled={loading || pin.length < 4}
                      className="flex-1"
                    >
                      {loading ? t('signingIn') : t('signIn')}
                    </Button>
                  </div>
                </form>
              ) : (
                <div className="grid grid-cols-2 gap-2 max-h-60 overflow-y-auto">
                  {pinUsers.map((u) => {
                    const roleKey = ROLE_LABEL_KEYS[u.role];
                    return (
                      <button
                        key={u.id}
                        type="button"
                        data-testid={`pin-user-tile-${u.id}`}
                        data-user-name={u.name}
                        data-user-role={u.role}
                        onClick={() => {
                          setSelectedPinUser(u);
                          setPin('');
                          setPinError(null);
                        }}
                        className="flex flex-col items-start gap-1 rounded-lg border border-border bg-card p-3 text-start transition-colors hover:border-primary hover:bg-accent"
                      >
                        <span className="font-semibold text-sm text-foreground truncate w-full">
                          {u.name}
                        </span>
                        <span className="text-xs px-2 py-0.5 rounded-full bg-muted text-muted-foreground capitalize">
                          {roleKey ? tStaff(roleKey) : u.role}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>
        ) : (
          <Card>
            <CardContent className="pt-6">
              <form onSubmit={handleLogin} className="space-y-4">
                <div className="space-y-2">
                  <Label htmlFor="email">{t('email')}</Label>
                  <Input
                    id="email"
                    type="email"
                    autoComplete="email"
                    value={email}
                    onFocus={() => setSignInMode('password')}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder={t('emailPlaceholder')}
                    dir="ltr"
                    required
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="password">{t('password')}</Label>
                  <div className="relative">
                    <Input
                      id="password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="current-password"
                      value={password}
                      onFocus={() => setSignInMode('password')}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder={t('passwordPlaceholder')}
                      className="pe-10"
                      required
                    />
                    <button
                      type="button"
                      data-testid="password-visibility-toggle"
                      onClick={() => setShowPassword(!showPassword)}
                      className="absolute end-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground focus:outline-none"
                      tabIndex={-1}
                    >
                      {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                </div>
                <label className="flex items-center gap-2 text-sm text-muted-foreground select-none cursor-pointer">
                  <input
                    type="checkbox"
                    checked={rememberMe}
                    onChange={(e) => setRememberMe(e.target.checked)}
                    className="rounded border-input text-primary focus:ring-primary"
                  />
                  {t('rememberMe')}
                </label>
                {loginError && <p className="text-sm text-destructive text-center">{loginError}</p>}
                <Button type="submit" disabled={loading} className="w-full" size="lg">
                  {loading ? t('signingIn') : t('signIn')}
                </Button>
                <button
                  type="button"
                  onClick={() => router.push('/auth/recover')}
                  className="w-full text-center text-sm text-muted-foreground hover:text-foreground transition-colors"
                >
                  {t('forgotPasswordLink')}
                </button>
              </form>
            </CardContent>
          </Card>
        )}

        <div className="mt-4 flex justify-center">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="sm" className="text-muted-foreground">
                <LifeBuoy className="size-4" />
                {tSupport('menuLabel')}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="center">
              <DropdownMenuItem
                onClick={() => window.setTimeout(() => setTicketDialogOpen(true), 0)}
              >
                <Ticket className="size-4" />
                {tSupport('menuSubmitTicket')}
              </DropdownMenuItem>
              <DropdownMenuItem asChild>
                <a href={WHATSAPP_COMMUNITY_URL} target="_blank" rel="noopener noreferrer">
                  <MessageCircle className="size-4" />
                  {tSupport('menuWhatsapp')}
                </a>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <Dialog open={ticketDialogOpen} onOpenChange={setTicketDialogOpen}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{tSupport('dialogTitle')}</DialogTitle>
          </DialogHeader>
          <SupportTicketForm
            endpoints={PRE_LOGIN_SUPPORT_ENDPOINTS}
            showDiagnosticsPreview={false}
          />
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginContent />
    </Suspense>
  );
}
