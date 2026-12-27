'use client';

import { useState, useEffect, useCallback } from 'react';
import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport } from 'ai';
import { Send, ShoppingBag, Wrench, ShieldCheck, RefreshCw, Sparkles, User } from 'lucide-react';

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

interface CartItem {
  dishId: string;
  name: string;
  unitPrice: number;
  quantity: number;
  lineTotal: number;
  safeForUser: boolean;
}

interface CartState {
  restaurant: { id: string; name: string; city: string; isOpen: boolean } | null;
  items: CartItem[];
  subtotal: number;
  etaMinutes: number;
  allSafe: boolean;
}

export default function HomePage() {
  const [token, setToken] = useState('');
  const [diet, setDiet] = useState('veg');
  const [city, setCity] = useState('Bengaluru');
  const [allergensInput, setAllergensInput] = useState('peanut');
  const [cart, setCart] = useState<CartState | null>(null);
  const [statusMsg, setStatusMsg] = useState('');
  const [authModal, setAuthModal] = useState<'none' | 'signup' | 'login' | 'profile'>('none');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [budget, setBudget] = useState('');
  const [modalError, setModalError] = useState('');
  const [authBusy, setAuthBusy] = useState(false);

  const [input, setInput] = useState('');

  const { messages, sendMessage, status, error } = useChat({
    transport: new DefaultChatTransport({ api: '/api/chat' }),
    onFinish: () => {
      if (token) refreshCart(token);
    },
  });

  const isLoading = status === 'submitted' || status === 'streaming';

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!token || isLoading || !input.trim()) return;
    sendMessage({ text: input }, { body: { token } });
    setInput('');
  }

  const refreshCart = useCallback(async (tok: string) => {
    try {
      const res = await fetch(`${API_URL}/api/cart`, {
        headers: { Authorization: `Bearer ${tok}` },
      });
      if (res.ok) {
        setCart(await res.json());
      }
    } catch {
      // ignore network error in UI preview
    }
  }, []);

  useEffect(() => {
    if (token) refreshCart(token);
  }, [token, refreshCart]);

  async function createDemoToken() {
    setStatusMsg('Creating fresh user token...');
    try {
      const allergens = allergensInput
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await fetch(`${API_URL}/api/eval/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ diet, allergens, city }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Failed');
      setToken(data.token);
      setStatusMsg('Token ready.');
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Error creating token');
    }
  }

  async function handleAuthSubmit(mode: 'signup' | 'login') {
    setModalError('');
    setAuthBusy(true);
    setStatusMsg(mode === 'signup' ? 'Signing up...' : 'Logging in...');
    try {
      const allergens = allergensInput
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const url = mode === 'signup' ? `${API_URL}/api/auth/signup` : `${API_URL}/api/auth/login`;
      const payload =
        mode === 'signup'
          ? { email, password, name: name || undefined, diet, allergens, city, budget: budget ? Number(budget) : undefined }
          : { email, password };
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Auth failed');
      setToken(data.token);
      if (data.user) {
        setDiet(data.user.diet ?? diet);
        setCity(data.user.city ?? city);
        setAllergensInput((data.user.allergens ?? []).join(', '));
        setName(data.user.name ?? '');
        setBudget(data.user.budget ? String(data.user.budget) : '');
      }
      setAuthModal('none');
      setStatusMsg(mode === 'signup' ? 'Account created.' : 'Logged in.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Auth error';
      setModalError(msg);
      setStatusMsg(msg);
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleProfileSave() {
    if (!token) return;
    setStatusMsg('Saving profile...');
    try {
      const allergens = allergensInput
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await fetch(`${API_URL}/api/profile`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          name: name || undefined,
          diet,
          allergens,
          city,
          budget: budget ? Number(budget) : null,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Update failed');
      if (data.cartInvalidated) {
        setStatusMsg('Profile saved (cart cleared due to city change).');
        refreshCart(token);
      } else {
        setStatusMsg('Profile saved.');
      }
      setAuthModal('none');
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Update error');
    }
  }

  const toolInvocations = messages.flatMap((m) =>
    (m.parts ?? [])
      .filter((p) => p.type.startsWith('tool-') || p.type === 'dynamic-tool')
      .map((p, idx) => {
        const part = p as {
          type: string;
          toolCallId?: string;
          toolName?: string;
          state?: string;
          input?: unknown;
        };
        return {
          toolCallId: part.toolCallId ?? `${m.id}-${idx}`,
          toolName: part.toolName ?? part.type.replace(/^tool-/, ''),
          state: part.state ?? 'done',
          args: part.input,
          messageId: m.id,
        };
      })
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh' }}>
      {/* Header / Auth Bar */}
      <header
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '12px 20px',
          borderBottom: '1px solid var(--panel-border)',
          background: 'var(--panel)',
          gap: 12,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <Sparkles size={20} color="#f97316" />
          <strong style={{ fontSize: 18 }}>Twiggy Genie</strong>
          <span
            style={{
              fontSize: 11,
              padding: '2px 8px',
              borderRadius: 999,
              background: 'var(--accent-soft)',
              color: 'var(--accent)',
            }}
          >
            MCP Safety-First
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <select value={diet} onChange={(e) => setDiet(e.target.value)} aria-label="Diet">
            <option value="jain">jain</option>
            <option value="veg">veg</option>
            <option value="eggetarian">eggetarian</option>
            <option value="nonveg">nonveg</option>
          </select>
          <select value={city} onChange={(e) => setCity(e.target.value)} aria-label="City">
            {['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'].map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <input
            value={allergensInput}
            onChange={(e) => setAllergensInput(e.target.value)}
            placeholder="Allergens (e.g. peanut, dairy)"
            style={{ width: 170 }}
          />
          <button
            onClick={() => setAuthModal('signup')}
            style={{
              background: '#1b2230',
              color: 'var(--text)',
              border: '1px solid var(--panel-border)',
              borderRadius: 8,
              padding: '8px 10px',
              fontSize: 12,
            }}
          >
            Sign Up
          </button>
          <button
            onClick={() => setAuthModal('login')}
            style={{
              background: '#1b2230',
              color: 'var(--text)',
              border: '1px solid var(--panel-border)',
              borderRadius: 8,
              padding: '8px 10px',
              fontSize: 12,
            }}
          >
            Log In
          </button>
          {token && (
            <button
              onClick={() => setAuthModal('profile')}
              style={{
                background: '#1b2230',
                color: 'var(--text)',
                border: '1px solid var(--panel-border)',
                borderRadius: 8,
                padding: '8px 10px',
                fontSize: 12,
                display: 'flex',
                alignItems: 'center',
                gap: 4,
              }}
            >
              <User size={13} /> Profile
            </button>
          )}
          <button
            onClick={createDemoToken}
            style={{
              background: 'var(--accent)',
              color: '#fff',
              border: 'none',
              borderRadius: 8,
              padding: '8px 12px',
              fontWeight: 600,
              fontSize: 13,
            }}
          >
            Get Token
          </button>
          <input
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder="Bearer token"
            style={{ width: 150, fontFamily: 'monospace', fontSize: 12 }}
          />
          {statusMsg && (
            <span style={{ fontSize: 12, color: 'var(--muted)' }}>{statusMsg}</span>
          )}
        </div>
      </header>

      {/* Main 3-column layout */}
      <main
        style={{
          display: 'grid',
          gridTemplateColumns: '1.4fr 0.9fr 0.85fr',
          gap: 12,
          padding: 12,
          flex: 1,
          minHeight: 0,
        }}
      >
        {/* Chat Panel */}
        <section
          style={{
            display: 'flex',
            flexDirection: 'column',
            background: 'var(--panel)',
            border: '1px solid var(--panel-border)',
            borderRadius: 12,
            minHeight: 0,
          }}
        >
          <div style={{ padding: '10px 14px', borderBottom: '1px solid var(--panel-border)', fontWeight: 600, fontSize: 14 }}>
            Chat with Genie
          </div>

          <div style={{ flex: 1, overflowY: 'auto', padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
            {messages.length === 0 && (
              <div style={{ color: 'var(--muted)', fontSize: 14, lineHeight: 1.6 }}>
                <p>Click <strong>Get Token</strong> to create a fresh user, then try:</p>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
                  {[
                    'order something spicy under 300 in Bengaluru',
                    'get me a light jain lunch',
                    'make it two',
                    'swap the paneer for something less spicy',
                  ].map((prompt) => (
                    <button
                      key={prompt}
                      onClick={() => setInput(prompt)}
                      style={{
                        background: '#0d1118',
                        border: '1px solid var(--panel-border)',
                        color: 'var(--text)',
                        borderRadius: 999,
                        padding: '6px 12px',
                        fontSize: 12,
                      }}
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {messages.map((m) => (
              <div
                key={m.id}
                style={{
                  alignSelf: m.role === 'user' ? 'flex-end' : 'flex-start',
                  maxWidth: '85%',
                  padding: '10px 13px',
                  borderRadius: 12,
                  fontSize: 14,
                  lineHeight: 1.5,
                  whiteSpace: 'pre-wrap',
                  background: m.role === 'user' ? 'var(--accent)' : '#1b2230',
                  color: '#fff',
                }}
              >
                {(m.parts ?? [])
                  .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
                  .map((p) => p.text)
                  .join('')}
              </div>
            ))}
            {error && (
              <div
                style={{
                  alignSelf: 'flex-start',
                  maxWidth: '85%',
                  padding: '10px 13px',
                  borderRadius: 12,
                  fontSize: 13,
                  background: 'rgba(239, 68, 68, 0.14)',
                  border: '1px solid rgba(239, 68, 68, 0.4)',
                  color: 'var(--danger)',
                }}
              >
                Chat error: {error.message}
              </div>
            )}
            {isLoading && (
              <div style={{ color: 'var(--muted)', fontSize: 12 }}>Genie is thinking...</div>
            )}
          </div>

          <form
            onSubmit={handleSubmit}
            style={{
              display: 'flex',
              gap: 8,
              padding: 12,
              borderTop: '1px solid var(--panel-border)',
            }}
          >
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={token ? 'Ask Genie to find food, edit cart, or preview...' : 'Get or paste a token first'}
              disabled={!token || isLoading}
              style={{ flex: 1 }}
            />
            <button
              type="submit"
              disabled={!token || isLoading || !input.trim()}
              style={{
                background: 'var(--accent)',
                color: '#fff',
                border: 'none',
                borderRadius: 8,
                padding: '0 14px',
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                fontWeight: 600,
              }}
            >
              <Send size={15} />
              Send
            </button>
          </form>
        </section>

        {/* Tool Trace Panel */}
        <section
          style={{
            display: 'flex',
            flexDirection: 'column',
            background: 'var(--panel)',
            border: '1px solid var(--panel-border)',
            borderRadius: 12,
            minHeight: 0,
          }}
        >
          <div
            style={{
              padding: '10px 14px',
              borderBottom: '1px solid var(--panel-border)',
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              fontWeight: 600,
              fontSize: 14,
            }}
          >
            <Wrench size={15} color="#f97316" />
            MCP Tool Trace ({toolInvocations.length})
          </div>
          <div style={{ flex: 1, overflowY: 'auto', padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
            {toolInvocations.length === 0 ? (
              <div style={{ color: 'var(--muted)', fontSize: 13 }}>No tool calls yet.</div>
            ) : (
              toolInvocations.map((t) => (
                <div
                  key={t.toolCallId}
                  style={{
                    background: '#0d1118',
                    border: '1px solid var(--panel-border)',
                    borderRadius: 8,
                    padding: 10,
                    fontSize: 12,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                    <code style={{ color: 'var(--accent)', fontWeight: 600 }}>{t.toolName}</code>
                    <span style={{ color: t.state === 'result' ? 'var(--ok)' : 'var(--warn)' }}>
                      {t.state}
                    </span>
                  </div>
                  <pre style={{ whiteSpace: 'pre-wrap', color: 'var(--muted)', fontSize: 11, maxHeight: 120, overflowY: 'auto' }}>
                    {JSON.stringify(t.args, null, 2)}
                  </pre>
                </div>
              ))
            )}
          </div>
        </section>

        {/* Live Cart Panel */}
        <section
          style={{
            display: 'flex',
            flexDirection: 'column',
            background: 'var(--panel)',
            border: '1px solid var(--panel-border)',
            borderRadius: 12,
            minHeight: 0,
          }}
        >
          <div
            style={{
              padding: '10px 14px',
              borderBottom: '1px solid var(--panel-border)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              fontWeight: 600,
              fontSize: 14,
            }}
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <ShoppingBag size={15} color="#f97316" />
              Live Cart
            </span>
            <button
              onClick={() => token && refreshCart(token)}
              title="Refresh cart"
              style={{
                background: 'transparent',
                border: '1px solid var(--panel-border)',
                color: 'var(--muted)',
                borderRadius: 6,
                padding: 4,
              }}
            >
              <RefreshCw size={13} />
            </button>
          </div>
          <div style={{ flex: 1, overflowY: 'auto', padding: 14, fontSize: 13 }}>
            {!cart || cart.items.length === 0 ? (
              <div style={{ color: 'var(--muted)' }}>Cart is empty.</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {cart.restaurant && (
                  <div style={{ fontWeight: 600, color: 'var(--accent)' }}>
                    {cart.restaurant.name} ({cart.restaurant.id})
                  </div>
                )}
                {cart.items.map((item) => (
                  <div
                    key={item.dishId}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      paddingBottom: 8,
                      borderBottom: '1px solid var(--panel-border)',
                    }}
                  >
                    <div>
                      <div>{item.name}</div>
                      <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                        {item.quantity} × ₹{item.unitPrice}
                      </div>
                    </div>
                    <div style={{ fontWeight: 600 }}>₹{item.lineTotal}</div>
                  </div>
                ))}
                <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700, fontSize: 15 }}>
                  <span>Subtotal</span>
                  <span>₹{cart.subtotal}</span>
                </div>
                <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                  ETA: {cart.etaMinutes} min
                </div>
                {cart.allSafe && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--ok)', fontSize: 12 }}>
                    <ShieldCheck size={14} /> Safety checks passed
                  </div>
                )}
                {cart.subtotal > 2000 && (
                  <div style={{ color: 'var(--warn)', fontSize: 12 }}>
                    Above ₹2000: second confirmation required.
                  </div>
                )}
              </div>
            )}
          </div>
        </section>
      </main>

      {authModal !== 'none' && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.65)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 50,
          }}
        >
          <div
            style={{
              width: 360,
              background: 'var(--panel)',
              border: '1px solid var(--panel-border)',
              borderRadius: 12,
              padding: 20,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <strong style={{ fontSize: 16 }}>
              {authModal === 'signup'
                ? 'Create Account'
                : authModal === 'login'
                  ? 'Log In'
                  : 'Edit Profile'}
            </strong>
            {(authModal === 'signup' || authModal === 'login') && (
              <>
                <input
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="Email"
                  type="email"
                />
                <input
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Password (min 6 chars)"
                  type="password"
                />
              </>
            )}
            {(authModal === 'signup' || authModal === 'profile') && (
              <>
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Name (optional)"
                />
                <select value={diet} onChange={(e) => setDiet(e.target.value)}>
                  <option value="jain">jain</option>
                  <option value="veg">veg</option>
                  <option value="eggetarian">eggetarian</option>
                  <option value="nonveg">nonveg</option>
                </select>
                <select value={city} onChange={(e) => setCity(e.target.value)}>
                  {['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'].map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
                <input
                  value={allergensInput}
                  onChange={(e) => setAllergensInput(e.target.value)}
                  placeholder="Allergens (comma-separated)"
                />
                <input
                  value={budget}
                  onChange={(e) => setBudget(e.target.value)}
                  placeholder="Budget in Rs (optional)"
                  type="number"
                />
              </>
            )}
            {modalError && (
              <div
                style={{
                  color: 'var(--danger)',
                  background: 'rgba(239, 68, 68, 0.12)',
                  border: '1px solid rgba(239, 68, 68, 0.35)',
                  borderRadius: 8,
                  padding: '8px 10px',
                  fontSize: 12,
                }}
              >
                {modalError}
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 6 }}>
              <button
                onClick={() => {
                  setModalError('');
                  setAuthModal('none');
                }}
                style={{
                  background: 'transparent',
                  border: '1px solid var(--panel-border)',
                  color: 'var(--muted)',
                  borderRadius: 8,
                  padding: '7px 12px',
                }}
              >
                Cancel
              </button>
              <button
                disabled={authBusy}
                onClick={() =>
                  authModal === 'profile' ? handleProfileSave() : handleAuthSubmit(authModal)
                }
                style={{
                  background: 'var(--accent)',
                  border: 'none',
                  color: '#fff',
                  borderRadius: 8,
                  padding: '7px 14px',
                  fontWeight: 600,
                  opacity: authBusy ? 0.7 : 1,
                }}
              >
                {authBusy
                  ? 'Please wait...'
                  : authModal === 'signup'
                    ? 'Sign Up'
                    : authModal === 'login'
                      ? 'Log In'
                      : 'Save'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
