import React, { useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import {
  Wallet,
  Lock,
  User,
  ArrowRight,
  Globe,
  Eye,
  EyeOff,
  Check,
  Server,
} from 'lucide-react';

export const Login = () => {
  const { login } = useAuth();
  const { lang, toggleLanguage } = useLanguage();

  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [isWakingUp, setIsWakingUp] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setIsWakingUp(false);

    // If request takes longer than 4.5 seconds, notify user that backend server is spinning up (free-tier cold start)
    const wakeupTimer = setTimeout(() => {
      setIsWakingUp(true);
    }, 4500);

    try {
      setLoading(true);
      const loggedInUser = await login(identifier, password, rememberMe);
      clearTimeout(wakeupTimer);
      const role = loggedInUser?.role;
      if (role === 'emi_agent') {
        try {
          window.history.pushState({}, '', '/emi');
          window.dispatchEvent(new PopStateEvent('popstate'));
        } catch (e) {}
      } else {
        // Owner, Admin, Loan Agent go directly to main dashboard page (/)
        try {
          window.history.pushState({}, '', '/');
          window.dispatchEvent(new PopStateEvent('popstate'));
        } catch (e) {}
      }
    } catch (err) {
      clearTimeout(wakeupTimer);
      setIsWakingUp(false);
      setError(err.message || 'Login failed. Please check credentials.');
    } finally {
      clearTimeout(wakeupTimer);
      setLoading(false);
    }
  };

  return (
    <div
      className="min-h-screen flex items-center justify-center p-4 relative overflow-hidden"
      style={{
        backgroundColor: '#F3F9FF',
        backgroundImage:
          'radial-gradient(circle at 92% 8%, rgba(85, 184, 245, 0.45) 0%, transparent 45%), radial-gradient(circle at 8% 85%, rgba(8, 120, 209, 0.25) 0%, transparent 50%), linear-gradient(165deg, #F3F9FF 0%, #EAF5FF 48%, #D5E9FA 100%)',
      }}
    >
      {/* Top right language toggle */}
      <div className="absolute top-5 right-5 flex items-center z-20">
        <button
          onClick={toggleLanguage}
          type="button"
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white/85 backdrop-blur-[20px] border border-[#D5E9FA] text-xs font-bold text-[#183653] hover:border-[#0878D1] hover:bg-white transition active:scale-95 shadow-sm cursor-pointer"
        >
          <Globe className="w-3.5 h-3.5 text-[#0878D1] shrink-0" />
          <span>{lang === 'ta' ? 'English' : 'தமிழ்'}</span>
        </button>
      </div>

      {/* Main Ocean Blue Glass Card */}
      <div className="max-w-[420px] w-full rounded-[24px] p-6 sm:p-8 relative z-10 bg-white/85 backdrop-blur-[20px] border border-[#D5E9FA] shadow-[0_20px_50px_rgba(8,120,209,0.10)] space-y-6 text-[#183653]">
        {/* Brand Header */}
        <div className="text-center space-y-2.5">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-gradient-to-br from-[#0878D1] to-[#064B8E] shadow-md shadow-[#0878D1]/20 border border-white text-white flex items-center justify-center">
            <Wallet className="w-7 h-7" />
          </div>
          <div>
            <h1 className="text-[22px] sm:text-[26px] leading-tight font-black tracking-tight text-[#183653]">
              VK BANKER'S & FINANCE
            </h1>
            <p className="text-[13px] text-[#0878D1] font-bold tracking-wide mt-1">
              வி.கே. பேங்கர்ஸ் & பைனான்ஸ்
            </p>
          </div>
          <p className="text-xs text-[#647C95] font-medium">
            {lang === 'ta'
              ? 'நிதி மற்றும் மாத தவணை மேலாண்மை - Staff & Agent Login'
              : 'Finance & Monthly EMI Management System'}
          </p>
        </div>

        {/* Cold-Start Waking Banner */}
        {isWakingUp && (
          <div className="p-3 rounded-2xl bg-[#EAF5FF] border border-[#D5E9FA] text-[#183653] text-xs font-semibold leading-relaxed flex items-center gap-2.5 animate-pulse">
            <Server className="w-4 h-4 text-[#0878D1] shrink-0" />
            <span>
              {lang === 'ta'
                ? 'சர்வர் தொடங்குகிறது, ஒரு நிமிடம் காத்திருக்கவும்...'
                : 'Server waking up... please wait a moment.'}
            </span>
          </div>
        )}

        {/* Error Notification */}
        {error && (
          <div className="p-3.5 rounded-2xl bg-[#FFD6D2] border border-[#9B2C2C]/20 text-[#9B2C2C] text-xs font-bold leading-relaxed">
            <div className="font-black flex items-center gap-1.5 mb-0.5">
              <span>⚠️</span>
              <span>Authentication Error:</span>
            </div>
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-bold text-[#183653] mb-1.5">
              Username or Email / பயனர்பெயர்
            </label>
            <div className="relative flex items-center">
              <User className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-[#0878D1] pointer-events-none" />
              <input
                type="text"
                required
                autoComplete="username"
                placeholder={lang === 'ta' ? 'பயனர்பெயர் அல்லது மின்னஞ்சல்' : 'Username or Email'}
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                className="input-ocean w-full pl-11 pr-4"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-[#183653] mb-1.5">
              Password / கடவுச்சொல்
            </label>
            <div className="relative flex items-center">
              <Lock className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-[#0878D1] pointer-events-none" />
              <input
                type={showPassword ? 'text' : 'password'}
                required
                autoComplete="current-password"
                placeholder="••••••••"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="input-ocean w-full pl-11 pr-11"
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                className="absolute right-3 top-1/2 -translate-y-1/2 p-1 text-[#647C95] hover:text-[#183653] transition cursor-pointer"
                tabIndex={-1}
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {/* Keep me signed in option */}
          <div className="flex items-center justify-between gap-3 pt-1 pb-1">
            <label className="flex items-center gap-2.5 cursor-pointer select-none group min-w-0">
              <input
                type="checkbox"
                checked={rememberMe}
                onChange={(e) => setRememberMe(e.target.checked)}
                className="sr-only"
              />
              <div
                className={`w-5 h-5 shrink-0 rounded-md border-[1.5px] flex items-center justify-center transition shadow-xs ${
                  rememberMe
                    ? 'bg-[#0878D1] border-[#064B8E] text-white'
                    : 'bg-white border-[#BFE3FA] group-hover:border-[#0878D1] text-transparent'
                }`}
              >
                <Check className="w-3.5 h-3.5 stroke-[3]" />
              </div>
              <div className="flex flex-col leading-tight">
                <span className="text-xs font-bold text-[#183653] transition">
                  {lang === 'ta' ? 'உள்நுழைந்தே இருக்கவும்' : 'Keep me signed in'}
                </span>
                <span className="text-[10px] text-[#647C95] font-medium mt-0.5">
                  {lang === 'ta' ? 'அடுத்த முறை தானாக திறக்கும்' : 'Stay signed in on this device'}
                </span>
              </div>
            </label>

            <span className="shrink-0 bg-[#EAF5FF] text-[#0878D1] border border-[#D5E9FA] px-2.5 py-1 rounded-full text-[10px] font-bold">
              Secure
            </span>
          </div>

          {/* Ocean Blue Primary Submit Button */}
          <button
            type="submit"
            disabled={loading}
            className="w-full h-12 text-sm font-black rounded-full bg-gradient-to-r from-[#0878D1] to-[#064B8E] hover:opacity-95 text-white shadow-md shadow-[#0878D1]/20 inline-flex items-center justify-center gap-2 active:scale-[0.98] transition cursor-pointer disabled:opacity-60"
          >
            {loading ? (
              <span>Signing in...</span>
            ) : (
              <>
                <span>Sign In / உள்நுழைக</span>
                <ArrowRight className="w-4 h-4 shrink-0" />
              </>
            )}
          </button>
        </form>
      </div>
    </div>
  );
};

export default Login;
