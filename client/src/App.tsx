import {
  Component,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim, fileToBase64 } from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import { api, type ApiResponse } from "./api";
import type { Actions } from "../../server/src/actions";
import QRCode from "qrcode";

const FIELDS = actionFields<typeof Actions>();

type GroupSummary = ApiResponse<typeof api, "listGroups">["groups"][number];
type GroupDetail = ApiResponse<typeof api, "getGroup">;
type Member = GroupDetail["members"][number];
type Expense = GroupDetail["expenses"][number];
type Profile = ApiResponse<typeof api, "getProfile">["profile"];
type SignedIn = NonNullable<Profile>;

type GroupTab = "overview" | "expenses" | "balances" | "members";

/** The two Balances-tab sections a person page can be opened from. Carried on
 * the person route so Back returns to that section, still expanded, instead
 * of the top of the Balances tab. */
type BalanceSection = "who-owes" | "per-person";

type Route =
  | { name: "home" }
  | { name: "create" }
  | { name: "join" }
  | {
      name: "group";
      groupId: number;
      tab: GroupTab;
      focusExpenseId?: number;
      focusSection?: BalanceSection;
      /** Land on the Expenses tab with this filter already applied. */
      expenseFilter?: "mine";
    }
  | {
      name: "person";
      groupId: number;
      memberId: number;
      fromSection?: BalanceSection;
      /** Set when this page was opened from another person page (your own
       * page's "With each person" list): Back returns to that page instead
       * of jumping straight past it to the Balances tab. */
      fromPersonId?: number;
    }
  | { name: "add-expense"; groupId: number; fromTab?: "overview" | "expenses" }
  | { name: "edit-expense"; groupId: number; expenseId: number }
  | { name: "summary"; groupId: number }
  | { name: "add-member"; groupId: number };

const rs = (n: number) => `Rs. ${n.toLocaleString()}`;

function todayStr(): string {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mm}-${dd}`;
}

function dateStrOffset(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mm}-${dd}`;
}

function prettyDate(iso: string): string {
  const [y = 1970, m = 1, d = 1] = iso.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  return date.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

/** Short date for the terse breakdown lines: "27 Nov" (no year). */
function shortDate(iso: string): string {
  const [y = 1970, m = 1, d = 1] = iso.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  return date.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
  });
}

function errText(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong. Try again.";
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const first = parts[0]?.[0] ?? "?";
  const second = parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? "") : "";
  return (first + second).toUpperCase();
}

const AVATAR_COLORS = [
  "bg-teal-700 text-teal-50",
  "bg-amber-600 text-amber-50",
  "bg-rose-700 text-rose-50",
  "bg-sky-700 text-sky-50",
  "bg-emerald-700 text-emerald-50",
  "bg-stone-700 text-stone-50",
  "bg-orange-700 text-orange-50",
  "bg-cyan-700 text-cyan-50",
];

function Avatar({ name, size = "md" }: { name: string; size?: "sm" | "md" | "lg" }) {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  const color = AVATAR_COLORS[hash % AVATAR_COLORS.length] ?? AVATAR_COLORS[0];
  const dims =
    size === "lg"
      ? "h-14 w-14 text-lg"
      : size === "sm"
        ? "h-8 w-8 text-xs"
        : "h-11 w-11 text-sm";
  return (
    <span
      aria-hidden="true"
      className={`flex ${dims} shrink-0 items-center justify-center rounded-full font-bold ${color}`}
    >
      {initials(name)}
    </span>
  );
}

/* ---------------------------------- Icons ---------------------------------- */

function Icon({ d, className = "h-5 w-5" }: { d: string; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d={d} />
    </svg>
  );
}

const I = {
  back: "M19 12H5 M12 19l-7-7 7-7",
  plus: "M12 5v14 M5 12h14",
  users: "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8 M22 21v-2a4 4 0 0 0-3-3.87 M16 3.13a4 4 0 0 1 0 7.75",
  receipt:
    "M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1Z M8 7h8 M8 11h8 M8 15h5",
  scale: "M12 3v18 M5 21h14 M12 6l-6 0 M6 6l-3 7a3.5 3.5 0 0 0 6 0L6 6 M18 6l-3 7a3.5 3.5 0 0 0 6 0l-3-7",
  home: "M3 10.5 12 3l9 7.5 M5 9.5V21h14V9.5",
  key: "M21 2l-2 2 m-7.6 7.6a5.5 5.5 0 1 1-7.78 7.78 5.5 5.5 0 0 1 7.78-7.78zm0 0L19 3m-3.5 3.5L18 9",
  copy: "M8 8h12v12H8z M4 4h12v12",
  check: "M20 6 9 17l-5-5",
  chevron: "m9 18 6-6-6-6",
  wallet: "M21 12V7H5a2 2 0 0 1 0-4h14v4 M3 5v14a2 2 0 0 0 2 2h16v-5 M18 12a2 2 0 0 0 0 4h4v-4Z",
  out: "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4 M16 17l5-5-5-5 M21 12H9",
  search: "M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16 M21 21l-4.3-4.3",
  arrowRight: "M5 12h14 M12 5l7 7-7 7",
  arrowUpRight: "M7 17 17 7 M8 7h9v9",
  arrowDownLeft: "M17 7 7 17 M16 17H7V8",
  clock: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20 M12 6v6l4 2",
  shield: "M12 22s8-3.6 8-10V5l-8-3-8 3v7c0 6.4 8 10 8 10z",
  x: "M18 6 6 18 M6 6l12 12",
  calendar: "M8 2v4 M16 2v4 M3 10h18 M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z",
  bell: "M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9 M10.3 21a1.94 1.94 0 0 0 3.4 0",
  camera:
    "M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z M12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z",
  download: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4 M7 10l5 5 5-5 M12 15V3",
  pencil: "M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z",
};

/* ------------------------------ Profile picker ------------------------------ */

/**
 * The real Google OAuth Client ID for this app (Web application client
 * "Group Expense Splitter Web", authorized JavaScript origin
 * https://muse.ai). A client ID is a public identifier, not a secret —
 * no client secret is used anywhere in this app.
 */
const GOOGLE_CLIENT_ID =
  "564274268427-p5va0tljap8bti82tmlfgp1fquei7iec.apps.googleusercontent.com";

/** Google's "G" mark, drawn inline so the app's own sign-in button (the
 * popup fallback below) is recognisable even when Google's embedded
 * button can't be drawn in this window. */
function GoogleGLogo() {
  return (
    <svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      <path fill="#FFC107" d="M43.6 20.1H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 13 4 4 13 4 24s9 20 20 20 20-9 20-20c0-1.3-.1-2.6-.4-3.9z" />
      <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.1H42V20H24v8h11.3c-.8 2.3-2.3 4.3-4.1 5.6l6.2 5.2C36.9 39.2 44 34 44 24c0-1.3-.1-2.6-.4-3.9z" />
    </svg>
  );
}

/**
 * Loads the Google Identity Services script exactly once per page and
 * resolves true when `window.google` is usable. Every Google sign-in
 * surface (the embedded button and the popup fallback) goes through this
 * one loader: earlier versions let each surface attach/remove its own
 * script tag, which raced in-flight loads and could leave window.google
 * half-initialised.
 */
let gsiLoadPromise: Promise<boolean> | null = null;
function loadGoogleIdentityServices(): Promise<boolean> {
  if (window.google?.accounts?.id) return Promise.resolve(true);
  if (gsiLoadPromise) return gsiLoadPromise;
  gsiLoadPromise = new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      window.clearInterval(poll);
      window.clearTimeout(deadline);
      if (!ok) gsiLoadPromise = null; // a later retry may reload the script
      resolve(ok);
    };
    const poll = window.setInterval(() => {
      if (window.google?.accounts?.id) finish(true);
    }, 200);
    const deadline = window.setTimeout(() => finish(Boolean(window.google?.accounts?.id)), 12000);
    const existing = document.querySelector<HTMLScriptElement>("script[data-google-gsi]");
    if (existing) return; // the poll above picks it up when it lands
    const script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    script.async = true;
    script.dataset.googleGsi = "true";
    script.addEventListener("load", () => {
      if (window.google?.accounts?.id) finish(true);
    });
    script.addEventListener("error", () => finish(false));
    document.head.appendChild(script);
  });
  return gsiLoadPromise;
}

/**
 * The popup sign-in flow (fallback): opens Google's own sign-in in a
 * separate popup window and resolves with the OAuth access token Google
 * returns. This path never depends on Google drawing anything inside
 * this page's window, but the window itself is its weak point in the
 * Muse app's embedded window: the popup kept coming back closed before
 * the token could return ("The Google sign-in window was closed before
 * finishing"), so the FedCM prompt below is tried first and this runs
 * only when FedCM can't be shown. The token is verified by the server
 * with Google before anyone is signed in (see signInWithGoogleToken).
 * Rejects with a plain-words message.
 */
function openGooglePopupSignIn(): Promise<string> {
  return loadGoogleIdentityServices().then(
    (loaded) =>
      new Promise<string>((resolve, reject) => {
        const g = window.google;
        if (!loaded || !g) {
          reject(new Error("Google's sign-in couldn't load — check your connection and try again."));
          return;
        }
        let done = false;
        const fail = (message: string) => {
          if (done) return;
          done = true;
          reject(new Error(message));
        };
        try {
          const client = g.accounts.oauth2.initTokenClient({
            client_id: GOOGLE_CLIENT_ID,
            scope: "openid email profile",
            callback: (response) => {
              if (done) return;
              if (response.access_token) {
                done = true;
                resolve(response.access_token);
              } else {
                fail("Google didn't complete the sign-in. Please try again.");
              }
            },
            error_callback: (error) => {
              if (error?.type === "popup_closed") {
                fail("The Google sign-in window was closed before finishing. Tap the button and complete the sign-in.");
              } else if (error?.type === "popup_failed_to_open") {
                fail("Your browser blocked the Google sign-in window. Allow popups for this app, then try again.");
              } else {
                fail("Google couldn't open its sign-in window here. Please try again.");
              }
            },
          });
          client.requestAccessToken({ prompt: "select_account" });
        } catch {
          fail("Google couldn't open its sign-in window here. Please try again.");
        }
      }),
  );
}

/**
 * Google sign-in: our own always-present "Sign in with Google" button
 * first asks the browser to show Google's account prompt itself (the
 * FedCM / One Tap flow, `google.accounts.id.prompt`). FedCM has no
 * separate sign-in window at all, so there is nothing for this app
 * window to lose — the popup flow that preceded it kept reporting "The
 * Google sign-in window was closed before finishing" in the Muse app's
 * embedded window, because the popup's route back to this page never
 * survived. If the browser declines to show the FedCM prompt (no Google
 * session, unsupported browser, an earlier dismissal still in
 * cool-down), the same tap falls through to the popup token flow (see
 * openGooglePopupSignIn). Google's own embedded button is offered as a
 * third way in whenever this window lets Google draw it; it is
 * initialised with FedCM on, so it too completes without a popup
 * window. Either way Google returns a token, which the parent passes
 * to the server — the server verifies the token with Google before
 * anyone is signed in.
 */
function GoogleSignInButton({
  onCredential,
  onAccessToken,
  onError,
}: {
  onCredential: (credential: string) => void;
  onAccessToken: (accessToken: string) => void;
  onError: (message: string) => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [notRendered, setNotRendered] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [popupPending, setPopupPending] = useState(false);
  const credentialRef = useRef(onCredential);
  credentialRef.current = onCredential;
  const accessTokenRef = useRef(onAccessToken);
  accessTokenRef.current = onAccessToken;
  const errorRef = useRef(onError);
  errorRef.current = onError;
  /** Poked by the GSI credential callback when a sign-in completes, so
   * the tap flow below can tell a FedCM sign-in landed. */
  const credentialNotifyRef = useRef<(() => void) | null>(null);

  /**
   * Initialise GSI's ID flow with FedCM enabled. Every call into
   * Google's script is guarded: if it throws (it can when this window's
   * origin isn't on the client's allow-list, or when it is
   * re-initialised after a remount), callers fall back to the
   * "couldn't load — Try again" state instead of crashing the page.
   */
  const initializeGoogleId = (g: NonNullable<Window["google"]>) => {
    try {
      g.accounts.id.initialize({
        client_id: GOOGLE_CLIENT_ID,
        use_fedcm_for_button: true,
        callback: (response) => {
          if (response.credential) {
            credentialRef.current(response.credential);
            credentialNotifyRef.current?.();
          } else {
            errorRef.current("Google didn't complete the sign-in. Please try again.");
          }
        },
      });
    } catch {
      // Already initialised by an earlier mount, or Google refused:
      // the prompt, the button render, and the popup can still work.
    }
  };

  /**
   * Ask the browser to show Google's own account prompt (FedCM / One
   * Tap). Resolves true when a credential arrived through the
   * initialize callback; false when the prompt was not displayed,
   * skipped, or dismissed — the caller then falls back to the popup.
   * FedCM is browser-mediated UI, not a window: it cannot be "closed
   * before finishing" the way the popup kept being in this app window.
   */
  const attemptFedCmSignIn = (): Promise<boolean> =>
    new Promise<boolean>((resolve) => {
      const g = window.google;
      if (!g?.accounts?.id) {
        resolve(false);
        return;
      }
      let settled = false;
      let startTimer: number | undefined;
      let shownTimer: number | undefined;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        if (startTimer !== undefined) window.clearTimeout(startTimer);
        if (shownTimer !== undefined) window.clearTimeout(shownTimer);
        credentialNotifyRef.current = null;
        resolve(ok);
      };
      credentialNotifyRef.current = () => finish(true);
      // The browser never showed anything (unsupported here, no Google
      // session, or an earlier dismissal is still in cool-down): move
      // on to the popup instead of waiting forever.
      startTimer = window.setTimeout(() => finish(false), 6000);
      try {
        g.accounts.id.prompt((notification) => {
          if (notification.isDisplayed()) {
            if (startTimer !== undefined) window.clearTimeout(startTimer);
            // The prompt is on screen — give the person time to use
            // it, but don't spin forever if they walk away from it.
            shownTimer = window.setTimeout(() => finish(false), 60000);
          } else if (
            notification.isNotDisplayed() ||
            notification.isSkippedMoment() ||
            notification.isDismissedMoment()
          ) {
            finish(false);
          }
        });
      } catch {
        finish(false);
      }
    });

  /** The primary tap: the browser's own Google prompt first (no
   * separate window to lose), the popup flow as its fallback. */
  const startSignIn = () => {
    errorRef.current("");
    setPopupPending(true);
    void (async () => {
      try {
        const loaded = await loadGoogleIdentityServices();
        const g = window.google;
        if (loaded && g) {
          initializeGoogleId(g);
          if (await attemptFedCmSignIn()) return;
        }
        const accessToken = await openGooglePopupSignIn();
        accessTokenRef.current(accessToken);
      } catch (e: unknown) {
        errorRef.current(e instanceof Error ? e.message : "Google sign-in failed. Please try again.");
      } finally {
        setPopupPending(false);
      }
    })();
  };

  useEffect(() => {
    let cancelled = false;
    let poll: number | undefined;
    let deadline: number | undefined;
    let waitPoll: number | undefined;
    let waitDeadline: number | undefined;
    const stopWatching = () => {
      if (poll !== undefined) window.clearInterval(poll);
      if (deadline !== undefined) window.clearTimeout(deadline);
    };
    const stopWaiting = () => {
      if (waitPoll !== undefined) window.clearInterval(waitPoll);
      if (waitDeadline !== undefined) window.clearTimeout(waitDeadline);
    };
    const render = () => {
      if (cancelled) return;
      const g = window.google;
      const host = hostRef.current;
      if (!g || !host) return;
      // Initialisation is guarded inside initializeGoogleId: a throw
      // from Google's script must never escape this effect, because an
      // unguarded throw here unmounts the whole React tree — the app
      // has no other boundary this deep — and the page goes blank.
      initializeGoogleId(g);
      try {
        host.innerHTML = "";
        g.accounts.id.renderButton(host, {
          theme: "outline",
          size: "large",
          text: "continue_with",
          shape: "rectangular",
          width: 300,
        });
      } catch {
        if (!cancelled) setLoadFailed(true);
        return;
      }
      // GSI gives no callback when it declines to draw the button (for
      // example when this window's origin isn't on the client's
      // allow-list): watch the host for a few seconds and say so, instead
      // of leaving a silent blank gap where the button should be.
      stopWatching();
      poll = window.setInterval(() => {
        if (cancelled || !hostRef.current) return;
        if (hostRef.current.childElementCount > 0) stopWatching();
      }, 400);
      deadline = window.setTimeout(() => {
        if (poll !== undefined) window.clearInterval(poll);
        if (!cancelled && hostRef.current && hostRef.current.childElementCount === 0) {
          setNotRendered(true);
        }
      }, 6000);
    };
    let script: HTMLScriptElement | null = null;
    const onLoad = () => render();
    const onFail = () => {
      if (!cancelled) setLoadFailed(true);
    };
    if (window.google?.accounts?.id) {
      render();
    } else if (attempt === 0 && document.querySelector("script[data-google-gsi]")) {
      // Another mount of this button already put the GSI script in the
      // page and it is still loading. Removing and re-adding the tag (the
      // old behaviour) races that load and can leave window.google
      // half-initialised; just wait for the in-flight script instead.
      waitPoll = window.setInterval(() => {
        if (cancelled) return;
        if (window.google?.accounts?.id) {
          stopWaiting();
          render();
        }
      }, 200);
      waitDeadline = window.setTimeout(() => {
        stopWaiting();
        if (!cancelled && !window.google?.accounts?.id) setLoadFailed(true);
      }, 10000);
    } else {
      // No script in the page yet (or an explicit "Try again" after a
      // failed load): attach to a fresh script element so the retry
      // really reloads it instead of listening to a dead tag.
      document.querySelector("script[data-google-gsi]")?.remove();
      script = document.createElement("script");
      script.src = "https://accounts.google.com/gsi/client";
      script.async = true;
      script.dataset.googleGsi = "true";
      script.addEventListener("load", onLoad);
      script.addEventListener("error", onFail);
      document.head.appendChild(script);
    }
    return () => {
      cancelled = true;
      stopWatching();
      stopWaiting();
      script?.removeEventListener("load", onLoad);
      script?.removeEventListener("error", onFail);
    };
  }, [attempt]);

  const retry = () => {
    setLoadFailed(false);
    setNotRendered(false);
    setAttempt((a) => a + 1);
  };

  return (
    <div>
      {/* Our own button is the primary sign-in control: it is always on
          screen and always tappable. Tapping it asks the browser to
          show Google's own account prompt (FedCM — no separate window
          that can be closed early), falling back to Google's sign-in
          popup only when the browser can't show that prompt. */}
      <button
        type="button"
        onClick={startSignIn}
        disabled={popupPending}
        className="flex w-full items-center justify-center gap-3 rounded-full border border-[var(--border)] bg-white px-4 py-2.5 font-semibold text-[#1f1f1f] shadow-sm disabled:opacity-60 dark:bg-[#131314] dark:text-[#e3e3e3]"
      >
        <GoogleGLogo />
        {popupPending ? "Opening Google sign-in…" : "Sign in with Google"}
      </button>

      {loadFailed ? (
        <div className="mt-3 rounded-xl bg-[var(--warn-soft)] px-3.5 py-2.5 text-sm leading-relaxed text-[var(--warn)]">
          <p>
            Google's sign-in couldn't load — check your connection, then tap
            the button above again.
          </p>
          <button
            type="button"
            onClick={retry}
            className="mt-2 rounded-full bg-[var(--surface)] px-3.5 py-1.5 font-semibold text-[var(--text)]"
          >
            Reload Google sign-in
          </button>
        </div>
      ) : notRendered ? (
        <p className="mt-3 text-center text-sm leading-relaxed text-[var(--dim)]">
          Google's own button doesn't appear in this window — the button
          above signs you in without it, so use that.
        </p>
      ) : (
        <>
          <p className="mt-3 text-center text-xs text-[var(--dim)]">or use Google's button:</p>
          <div ref={hostRef} className="mt-1.5 flex min-h-[44px] justify-center" aria-label="Sign in with Google (Google's button)" />
        </>
      )}
    </div>
  );
}

/**
 * The full Google sign-in block — the sign-in button (the browser's
 * FedCM prompt first, the popup flow as fallback, and Google's embedded
 * button when this window allows it), the "Verifying…"
 * state, and the error line — shared by the sign-in screen and the home
 * screen. The home screen shows it to test-profile users: the app opens
 * straight into whichever profile was last active, so without this the
 * Google option only existed behind the small "Switch" button and
 * people already in the app never saw it.
 */
function GoogleSignInBlock({ onSignedIn }: { onSignedIn: () => void }) {
  const [googleError, setGoogleError] = useState("");
  const googleSignIn = useMutation({
    mutationFn: async (credential: string) => await api.signInWithGoogle({ credential }),
    onSuccess: () => {
      setGoogleError("");
      onSignedIn();
    },
    onError: (e) => setGoogleError(errText(e)),
  });
  const googleTokenSignIn = useMutation({
    mutationFn: async (accessToken: string) => await api.signInWithGoogleToken({ accessToken }),
    onSuccess: () => {
      setGoogleError("");
      onSignedIn();
    },
    onError: (e) => setGoogleError(errText(e)),
  });
  return (
    <div>
      <GoogleSignInButton
        onCredential={(credential) => googleSignIn.mutate(credential)}
        onAccessToken={(accessToken) => googleTokenSignIn.mutate(accessToken)}
        onError={setGoogleError}
      />
      {(googleSignIn.isPending || googleTokenSignIn.isPending) && (
        <p className="mt-2 text-center text-sm text-[var(--dim)]">Verifying with Google…</p>
      )}
      {googleError && <p className="mt-2 text-sm text-[var(--bad)]">{googleError}</p>}
    </div>
  );
}

function ProfileScreen() {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [formError, setFormError] = useState("");

  const profiles = useQuery({
    queryKey: ["profiles"],
    queryFn: () => api.listProfiles({}),
  });
  const list = profiles.data?.profiles ?? [];

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["profile"] });
    void queryClient.invalidateQueries({ queryKey: ["profiles"] });
    // Identity changed: the group list and every cached group detail were
    // fetched as the previous profile (their name, position, and action
    // buttons). Drop those caches outright — invalidating alone left the
    // old profile's group view on screen for the next profile.
    queryClient.removeQueries({ queryKey: ["groups"] });
    queryClient.removeQueries({ queryKey: ["group"] });
  };

  const create = useMutation({
    mutationFn: async () => await api.createProfile({ name: name.trim() }),
    onSuccess: () => {
      setFormError("");
      setName("");
      refresh();
    },
    onError: (e) => setFormError(errText(e)),
  });

  const pick = useMutation({
    mutationFn: async (profileId: number) => await api.switchProfile({ profileId }),
    onSuccess: () => {
      setFormError("");
      refresh();
    },
    onError: (e) => setFormError(errText(e)),
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setFormError("Type a name for the test profile first.");
      return;
    }
    create.mutate();
  };

  return (
    <div className="mx-auto max-w-md">
      <div className="rounded-b-[28px] bg-[var(--band)] px-6 pb-8 pt-10 text-[var(--band-text)]">
        <p className="font-ledger text-3xl font-bold leading-tight">
          Split costs,
          <br />
          fairly.
        </p>
        <p className="mt-3 text-[15px] leading-relaxed text-[var(--band-dim)]">
          Hotel dinners, university expenses, trips — a share only becomes a debt
          when that person accepts it, and a payment only clears when the receiver
          confirms it.
        </p>
      </div>
      <div className="card-shadow mx-4 -mt-5 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-5">
        <h1 className="font-ledger text-xl font-bold">Sign in</h1>
        <p className="mt-1 text-sm text-[var(--dim)]">
          Use your Google account for real, or a test profile below for
          testing. Either way, you only see the groups that account or
          profile is a member of.
        </p>

        <div className="mt-4">
          <GoogleSignInBlock
            onSignedIn={() => {
              setFormError("");
              refresh();
            }}
          />
        </div>
        <p className="mt-3 text-xs leading-relaxed text-[var(--dim)]">
          Google verifies your name and email; the app never sees your Google
          password. Groups whose member list carries your Google email open
          for you as soon as you sign in.
        </p>

        <h2 className="mt-6 border-t border-[var(--border)] pt-4 font-ledger text-base font-bold">
          Test profiles
        </h2>
        <p className="mt-1 text-sm text-[var(--dim)]">
          No email, no password, no code — pick a test profile to act as that
          person while testing.
        </p>

        {profiles.isPending && (
          <p className="mt-4 text-sm text-[var(--dim)]">Loading profiles…</p>
        )}
        {profiles.error && (
          <p className="mt-4 text-sm text-[var(--bad)]">{errText(profiles.error)}</p>
        )}
        {profiles.data && list.length > 0 && (
          <div className="mt-4 space-y-2">
            {list.map((p) =>
              p.google_linked ? (
                <div
                  key={p.id}
                  className="flex w-full items-center gap-3 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5"
                >
                  <Avatar name={p.name} size="sm" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold leading-tight">{p.name}</span>
                    <span className="block truncate text-xs text-[var(--dim)]">
                      Google account · {p.email}
                    </span>
                  </span>
                  <span className="shrink-0 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-xs font-semibold text-[var(--accent)]">
                    Use Google sign-in
                  </span>
                </div>
              ) : (
                <button
                  key={p.id}
                  onClick={() => pick.mutate(p.id)}
                  disabled={pick.isPending}
                  className="flex w-full items-center gap-3 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-left disabled:opacity-60"
                >
                  <Avatar name={p.name} size="sm" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold leading-tight">{p.name}</span>
                    <span className="block text-xs text-[var(--dim)]">@{p.key}</span>
                  </span>
                  <Icon d={I.arrowRight} className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                </button>
              ),
            )}
          </div>
        )}
        {profiles.data && list.length === 0 && (
          <p className="mt-4 rounded-xl bg-[var(--surface-alt)] p-3 text-sm text-[var(--dim)]">
            No test profiles yet. Create the first one below — for example
            “Uzair” — then create more (Ahmed, Sara, Bilal…) to test the app as
            different people.
          </p>
        )}

        <form onSubmit={submit} className="mt-5 border-t border-[var(--border)] pt-4">
          <label htmlFor="profile-name" className="block text-sm font-medium">
            New test profile — name
          </label>
          <input
            id="profile-name"
            {...FIELDS.createProfile.name}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Uzair, Ahmed, Sara, Bilal"
            className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5"
          />
          {formError && <p className="mt-3 text-sm text-[var(--bad)]">{formError}</p>}
          <button
            type="submit"
            disabled={create.isPending}
            className="mt-4 w-full rounded-xl bg-[var(--accent)] px-4 py-3 font-semibold text-white disabled:opacity-60"
          >
            {create.isPending ? "Creating…" : "Create profile & continue"}
          </button>
          <p className="mt-3 text-xs leading-relaxed text-[var(--dim)]">
            Test profiles are fake accounts kept only in this app — nothing is
            verified and anyone testing here can act as any test profile.
            Google accounts above are verified by Google and can only be
            entered through Google sign-in.
          </p>
        </form>
      </div>
    </div>
  );
}

function ScreenHeader({
  title,
  subtitle,
  onBack,
  backLabel = "Back",
}: {
  title: string;
  subtitle?: string;
  onBack: () => void;
  backLabel?: string;
}) {
  return (
    <div className="mb-4">
      <button
        onClick={onBack}
        className="inline-flex items-center gap-1.5 text-sm font-semibold text-[var(--accent)]"
      >
        <Icon d={I.back} className="h-4 w-4" /> {backLabel}
      </button>
      <h1 className="font-ledger mt-2 text-2xl font-bold leading-tight">{title}</h1>
      {subtitle && <p className="mt-1 text-sm text-[var(--dim)]">{subtitle}</p>}
    </div>
  );
}

/* ------------------------------- Home screen ------------------------------- */

function GroupsHome({ go, profile }: { go: (r: Route) => void; profile: SignedIn }) {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const groups = useQuery({ queryKey: ["groups"], queryFn: () => api.listGroups({}) });

  const switchProfile = useMutation({
    mutationFn: async () => await api.clearProfile({}),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["profile"] });
      void queryClient.invalidateQueries({ queryKey: ["profiles"] });
      // Drop the identity-dependent caches (see ProfileScreen): the next
      // profile must never see this profile's cached group views.
      queryClient.removeQueries({ queryKey: ["groups"] });
      queryClient.removeQueries({ queryKey: ["group"] });
    },
    onError: () => {},
  });

  // Same cache reset as a profile switch: after a Google sign-in the
  // group list and details must be re-read as the Google account.
  const handleGoogleSignedIn = () => {
    void queryClient.invalidateQueries({ queryKey: ["profile"] });
    void queryClient.invalidateQueries({ queryKey: ["profiles"] });
    queryClient.removeQueries({ queryKey: ["groups"] });
    queryClient.removeQueries({ queryKey: ["group"] });
  };

  const all = groups.data?.groups ?? [];
  const filtered = all.filter(
    (g) =>
      search.trim() === "" ||
      g.name.toLowerCase().includes(search.trim().toLowerCase()) ||
      g.context.toLowerCase().includes(search.trim().toLowerCase()),
  );
  const totalOpen = all.reduce((s, g) => s + g.open_amount, 0);
  const totalPending = all.reduce((s, g) => s + g.pending_approvals, 0);
  const totalJoinReq = all.reduce((s, g) => s + g.pending_join_requests, 0);

  return (
    <div>
      {/* Header band */}
      <div className="rounded-b-[28px] bg-[var(--band)] px-5 pb-6 pt-6 text-[var(--band-text)]">
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <Avatar name={profile.name} size="lg" />
            <div className="min-w-0">
              <p className="truncate text-lg font-bold leading-tight">{profile.name}</p>
              <p className="truncate text-sm text-[var(--band-dim)]">
                {profile.google_linked
                  ? `Google account · ${profile.email}`
                  : `Test profile · @${profile.key}`}
              </p>
            </div>
          </div>
          <button
            onClick={() => switchProfile.mutate()}
            disabled={switchProfile.isPending}
            aria-label="Switch profile"
            className="flex shrink-0 items-center gap-1.5 rounded-full border border-white/25 px-3 py-1.5 text-sm font-medium disabled:opacity-60"
          >
            <Icon d={I.users} className="h-4 w-4" /> Switch
          </button>
        </div>
        <div className="mt-5 grid grid-cols-3 gap-2 text-center">
          <div className="rounded-2xl bg-white/10 px-2 py-3">
            <p className="font-ledger text-xl font-bold">{all.length}</p>
            <p className="text-xs text-[var(--band-dim)]">Your groups</p>
          </div>
          <div className="rounded-2xl bg-white/10 px-2 py-3">
            <p className="font-ledger text-xl font-bold">{rs(totalOpen)}</p>
            <p className="text-xs text-[var(--band-dim)]">Still open</p>
          </div>
          <div className="rounded-2xl bg-white/10 px-2 py-3">
            <p className="font-ledger text-xl font-bold">{totalPending + totalJoinReq}</p>
            <p className="text-xs text-[var(--band-dim)]">Need action</p>
          </div>
        </div>
      </div>

      <div className="px-4">
        {/* Google sign-in, offered right here while a test profile is
            active: the app reopens on the last-used profile, so this is
            the screen people actually land on. */}
        {!profile.google_linked && (
          <div className="card-shadow mt-4 rounded-[var(--radius)] border-2 border-[var(--accent)] bg-[var(--surface)] p-4">
            <p className="font-ledger text-lg font-bold leading-tight">Sign in with Google</p>
            <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
              You're using the test profile @{profile.key}. Sign in with your
              real Google account instead — groups whose member list carries
              your Google email open for you as soon as you do.
            </p>
            <div className="mt-3">
              <GoogleSignInBlock onSignedIn={handleGoogleSignedIn} />
            </div>
          </div>
        )}

        {/* Actions */}
        <div className="mt-4 grid grid-cols-2 gap-3">
          <button
            onClick={() => go({ name: "create" })}
            className="flex items-center gap-3 rounded-[var(--radius)] bg-[var(--accent)] p-4 text-left text-white"
          >
            <span className="flex h-10 w-10 items-center justify-center rounded-full bg-white/20">
              <Icon d={I.plus} />
            </span>
            <span>
              <span className="block font-bold leading-tight">New group</span>
              <span className="block text-xs opacity-80">You become admin</span>
            </span>
          </button>
          <button
            onClick={() => go({ name: "join" })}
            className="card-shadow flex items-center gap-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4 text-left"
          >
            <span className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent)]">
              <Icon d={I.key} />
            </span>
            <span>
              <span className="block font-bold leading-tight">Join a group</span>
              <span className="block text-xs text-[var(--dim)]">With an invite code</span>
            </span>
          </button>
        </div>

        {/* Search + list */}
        <div className="mt-6 flex items-center justify-between gap-3">
          <h2 className="font-ledger text-xl font-bold">Your groups</h2>
          <p className="inline-flex items-center gap-1 text-xs text-[var(--dim)]">
            <Icon d={I.shield} className="h-3.5 w-3.5" /> Only groups you're in
          </p>
        </div>
        {all.length > 3 && (
          <div className="relative mt-3">
            <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--dim)]">
              <Icon d={I.search} className="h-4 w-4" />
            </span>
            <label htmlFor="group-search" className="sr-only">Search your groups</label>
            <input
              id="group-search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search groups…"
              className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] py-2.5 pl-9 pr-3"
            />
          </div>
        )}

        {groups.isPending && <p className="mt-4 text-sm text-[var(--dim)]">Loading your groups…</p>}
        {groups.error && <p className="mt-4 text-sm text-[var(--bad)]">{errText(groups.error)}</p>}
        {groups.data && all.length === 0 && (
          <div className="card-shadow mt-4 rounded-[var(--radius)] border border-dashed border-[var(--border)] bg-[var(--surface)] p-6 text-center">
            <p className="font-ledger text-lg font-semibold">No groups yet</p>
            <p className="mx-auto mt-1 max-w-xs text-sm text-[var(--dim)]">
              Create your first group for a dinner, a university expense, or a trip —
              or join a friend's group with their invite code. You only ever see
              groups you are a member of.
            </p>
            {/* The empty state carries its own ways forward, so a profile
                with no groups (a fresh test profile, say) never lands on a
                dead end: create, join, or switch to a different profile. */}
            <div className="mx-auto mt-4 flex max-w-xs flex-col gap-2">
              <button
                type="button"
                onClick={() => go({ name: "create" })}
                className="w-full rounded-xl bg-[var(--accent)] px-4 py-2.5 text-sm font-semibold text-white"
              >
                Create a group
              </button>
              <button
                type="button"
                onClick={() => go({ name: "join" })}
                className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-4 py-2.5 text-sm font-semibold"
              >
                Join a group
              </button>
              <button
                type="button"
                onClick={() => switchProfile.mutate()}
                disabled={switchProfile.isPending}
                className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-4 py-2.5 text-sm font-semibold disabled:opacity-60"
              >
                {switchProfile.isPending ? "Switching…" : "Switch profile"}
              </button>
            </div>
          </div>
        )}
        {groups.data && all.length > 0 && filtered.length === 0 && (
          <p className="mt-4 text-sm text-[var(--dim)]">No group matches “{search}”.</p>
        )}
        <div className="mt-3 space-y-3 pb-2">
          {filtered.map((g: GroupSummary) => (
            <button
              key={g.id}
              onClick={() => go({ name: "group", groupId: g.id, tab: "overview" })}
              className="card-shadow block w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4 text-left"
            >
              <div className="flex items-start gap-3">
                <Avatar name={g.name} size="lg" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-start justify-between gap-2">
                    <p className="font-ledger text-lg font-bold leading-snug">{g.name}</p>
                    <Icon d={I.chevron} className="mt-1 h-4 w-4 shrink-0 text-[var(--dim)]" />
                  </div>
                  {g.context && <p className="text-sm text-[var(--dim)]">{g.context}</p>}
                  <p className="mt-1.5 text-sm text-[var(--dim)]">
                    {g.member_count} {g.member_count === 1 ? "member" : "members"} ·{" "}
                    {g.expense_count} {g.expense_count === 1 ? "expense" : "expenses"}
                  </p>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {g.open_amount > 0 ? (
                      <span className="rounded-full bg-[var(--accent-soft)] px-2.5 py-1 text-xs font-semibold text-[var(--accent)]">
                        {rs(g.open_amount)} still open
                      </span>
                    ) : (
                      <span className="rounded-full bg-[var(--good-soft)] px-2.5 py-1 text-xs font-semibold text-[var(--good)]">
                        All settled
                      </span>
                    )}
                    {g.pending_approvals > 0 && (
                      <span className="rounded-full bg-[var(--warn-soft)] px-2.5 py-1 text-xs font-semibold text-[var(--warn)]">
                        {g.pending_approvals} to approve
                      </span>
                    )}
                    {g.pending_join_requests > 0 && (
                      <span className="rounded-full bg-[var(--warn-soft)] px-2.5 py-1 text-xs font-semibold text-[var(--warn)]">
                        {g.pending_join_requests} join {g.pending_join_requests === 1 ? "request" : "requests"}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

/* ---------------------------- Create group screen --------------------------- */

function CreateGroupScreen({ go }: { go: (r: Route) => void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [context, setContext] = useState("");
  const [formError, setFormError] = useState("");

  const create = useMutation({
    mutationFn: async () =>
      await api.createGroup({ name: name.trim(), context: context.trim() }),
    onSuccess: (res) => {
      setFormError("");
      void queryClient.invalidateQueries({ queryKey: ["groups"] });
      go({ name: "group", groupId: res.id, tab: "overview" });
    },
    onError: (e) => setFormError(errText(e)),
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setFormError("Give the group a name first.");
      return;
    }
    create.mutate();
  };

  const occasions = ["Hotel / restaurant", "University", "Trip", "Home", "Office"];

  return (
    <div className="px-4 pt-4">
      <ScreenHeader
        title="New group"
        subtitle="For any shared cost — a hotel dinner, university expenses, a trip, anything. You'll be the admin and its first member."
        onBack={() => go({ name: "home" })}
        backLabel="Your groups"
      />
      <form
        onSubmit={submit}
        className="card-shadow rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-5"
      >
        <label htmlFor="group-name" className="block text-sm font-medium">Group name</label>
        <input
          id="group-name"
          {...FIELDS.createGroup.name}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g. Hunza friends, Hostel roommates"
          className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-base"
        />
        <label htmlFor="group-context" className="mt-4 block text-sm font-medium">
          What's it for? <span className="font-normal text-[var(--dim)]">(optional)</span>
        </label>
        <input
          id="group-context"
          {...FIELDS.createGroup.context}
          value={context}
          onChange={(e) => setContext(e.target.value)}
          placeholder="e.g. Dinner at the hotel"
          className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-base"
        />
        <div className="mt-2 flex flex-wrap gap-2">
          {occasions.map((o) => (
            <button
              key={o}
              type="button"
              onClick={() => setContext(o)}
              className={`rounded-full border px-3 py-1.5 text-sm ${
                context === o
                  ? "border-[var(--accent)] bg-[var(--accent-soft)] font-semibold"
                  : "border-[var(--border)] bg-[var(--bg)]"
              }`}
            >
              {o}
            </button>
          ))}
        </div>
        {formError && <p className="mt-3 text-sm text-[var(--bad)]">{formError}</p>}
        <button
          type="submit"
          disabled={create.isPending}
          className="mt-5 w-full rounded-xl bg-[var(--accent)] px-4 py-3 text-base font-semibold text-white disabled:opacity-60"
        >
          {create.isPending ? "Creating…" : "Create group"}
        </button>
        <p className="mt-3 text-xs leading-relaxed text-[var(--dim)]">
          After creating it, open the Members tab to add people and link them to
          their test profiles, or share the group's invite code — people who use
          it send a join request that you approve. Only members can see the group
          and its expenses.
        </p>
      </form>
    </div>
  );
}

/* ----------------------------- Join group screen ---------------------------- */

function JoinGroupScreen({ go, profile }: { go: (r: Route) => void; profile: SignedIn }) {
  const queryClient = useQueryClient();
  const [code, setCode] = useState("");
  const [name, setName] = useState(profile.name);
  const [phone, setPhone] = useState("");
  const [error, setError] = useState("");
  const [sentTo, setSentTo] = useState("");
  const [claimedIn, setClaimedIn] = useState("");

  const preview = useMutation({
    mutationFn: async () => await api.previewJoinCode({ joinCode: code.trim() }),
    onError: (e) => setError(errText(e)),
  });

  const send = useMutation({
    mutationFn: async () =>
      await api.requestToJoin({ joinCode: code.trim(), name: name.trim(), phone: phone.trim() }),
    onSuccess: (res) => {
      setSentTo(res.group_name);
      setError("");
      void queryClient.invalidateQueries({ queryKey: ["groups"] });
    },
    onError: (e) => setError(errText(e)),
  });

  const claim = useMutation({
    mutationFn: async (memberId: number) => await api.claimMember({ memberId }),
    onSuccess: (_res, _id) => {
      setError("");
      void queryClient.invalidateQueries({ queryKey: ["groups"] });
      if (preview.data?.found) setClaimedIn(preview.data.group_name);
    },
    onError: (e) => setError(errText(e)),
  });

  const find = (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setSentTo("");
    setClaimedIn("");
    if (!code.trim()) {
      setError("Enter the invite code you were given.");
      return;
    }
    preview.mutate();
  };

  const submitRequest = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError("Enter your name so the group admin knows who is asking to join.");
      return;
    }
    send.mutate();
  };

  const p = preview.data;

  return (
    <div className="px-4 pt-4">
      <ScreenHeader
        title="Join a group"
        subtitle="Someone shared a group invite code with you? Enter it here. The group only appears in your groups once you're a member."
        onBack={() => go({ name: "home" })}
        backLabel="Your groups"
      />
      <div className="card-shadow rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-5">
        <form onSubmit={find} className="flex gap-2">
          <div className="min-w-0 flex-1">
            <label htmlFor="join-code" className="sr-only">Invite code</label>
            <input
              id="join-code"
              {...FIELDS.previewJoinCode.joinCode}
              value={code}
              onChange={(e) => {
                setCode(e.target.value.toUpperCase());
                preview.reset();
                setSentTo("");
                setClaimedIn("");
              }}
              placeholder="e.g. K7QX2M"
              autoCapitalize="characters"
              className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-base uppercase tracking-widest"
            />
          </div>
          <button
            type="submit"
            disabled={preview.isPending}
            className="shrink-0 rounded-xl bg-[var(--accent)] px-4 py-2.5 font-semibold text-white disabled:opacity-60"
          >
            {preview.isPending ? "Looking…" : "Find group"}
          </button>
        </form>

        {preview.isSuccess && p && !p.found && (
          <p className="mt-4 text-sm text-[var(--bad)]">
            No group found with that code. Check the code and try again.
          </p>
        )}
        {claimedIn && (
          <div className="mt-4 rounded-xl bg-[var(--good-soft)] p-4">
            <p className="font-semibold text-[var(--good)]">You're in “{claimedIn}” now.</p>
            <button
              onClick={() => go({ name: "home" })}
              className="mt-2 inline-flex items-center gap-1.5 text-sm font-semibold text-[var(--accent)]"
            >
              Open your groups <Icon d={I.arrowRight} className="h-4 w-4" />
            </button>
          </div>
        )}
        {preview.isSuccess && p?.found && sentTo && (
          <div className="mt-4 rounded-xl bg-[var(--good-soft)] p-4">
            <p className="font-medium text-[var(--good)]">
              Request sent to “{sentTo}”. Once the group admin approves it, the group
              will appear in your groups.
            </p>
            <button
              onClick={() => go({ name: "home" })}
              className="mt-2 inline-flex items-center gap-1.5 text-sm font-semibold text-[var(--accent)]"
            >
              Back to your groups <Icon d={I.arrowRight} className="h-4 w-4" />
            </button>
          </div>
        )}
        {preview.isSuccess && p?.found && !sentTo && !claimedIn && (
          <div className="mt-4 rounded-xl bg-[var(--surface-alt)] p-4">
            <div className="flex items-center gap-3">
              <Avatar name={p.group_name} />
              <div>
                <p className="font-ledger text-lg font-bold leading-tight">{p.group_name}</p>
                <p className="text-sm text-[var(--dim)]">
                  {p.member_count} {p.member_count === 1 ? "member" : "members"} in this group
                </p>
              </div>
            </div>
            {p.already_member ? (
              <>
                <p className="mt-3 text-sm font-medium text-[var(--good)]">
                  You're already a member of this group.
                </p>
                <button
                  onClick={() => go({ name: "home" })}
                  className="mt-2 inline-flex items-center gap-1.5 text-sm font-semibold text-[var(--accent)]"
                >
                  Open it from your groups <Icon d={I.arrowRight} className="h-4 w-4" />
                </button>
              </>
            ) : p.request_pending ? (
              <p className="mt-3 text-sm font-medium text-[var(--warn)]">
                Your request is already waiting — the group admin hasn't approved it yet.
              </p>
            ) : (
              <>
                {p.claimable_members.length > 0 && (
                  <div className="mt-4 rounded-xl border border-[var(--warn)] bg-[var(--surface)] p-3">
                    <p className="text-sm font-semibold">Were you already added by the admin?</p>
                    <p className="mt-0.5 text-sm text-[var(--dim)]">
                      If one of these is you, claim it and you're a member straight away —
                      no need to wait for approval.
                    </p>
                    <div className="mt-2 space-y-2">
                      {p.claimable_members.map((m) => (
                        <div key={m.id} className="flex flex-wrap items-center justify-between gap-2">
                          <p className="text-sm font-medium">
                            {m.name}
                            {m.phone ? <span className="font-normal text-[var(--dim)]"> · {m.phone}</span> : null}
                          </p>
                          <button
                            onClick={() => claim.mutate(m.id)}
                            disabled={claim.isPending}
                            className="rounded-lg bg-[var(--accent)] px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-60"
                          >
                            This is me
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                <form onSubmit={submitRequest} className="mt-4">
                  <p className="text-sm font-semibold">Or ask the admin to let you in</p>
                  <label htmlFor="join-name" className="mt-2 block text-sm font-medium">Your name in this group</label>
                  <input
                    id="join-name"
                    {...FIELDS.requestToJoin.name}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5"
                  />
                  <label htmlFor="join-phone" className="mt-3 block text-sm font-medium">
                    Phone number <span className="font-normal text-[var(--dim)]">(optional)</span>
                  </label>
                  <input
                    id="join-phone"
                    {...FIELDS.requestToJoin.phone}
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    inputMode="tel"
                    placeholder="03xx xxxxxxx"
                    className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5"
                  />
                  <p className="mt-2 text-xs text-[var(--dim)]">
                    {profile.google_linked
                      ? `The request goes with your Google account (${profile.email}), so the admin knows who is asking.`
                      : `The request goes with your test profile (@${profile.key}), so the admin knows who is asking.`}
                  </p>
                  <button
                    type="submit"
                    disabled={send.isPending}
                    className="mt-3 w-full rounded-xl bg-[var(--accent)] px-4 py-3 font-semibold text-white disabled:opacity-60"
                  >
                    {send.isPending ? "Sending…" : "Send join request"}
                  </button>
                </form>
              </>
            )}
          </div>
        )}
        {error && <p className="mt-3 text-sm text-[var(--bad)]">{error}</p>}
      </div>
    </div>
  );
}

/* ------------------------- Balances: who owes whom ------------------------- */

type NettedPair = {
  debtorId: number;
  debtorName: string;
  creditorId: number;
  creditorName: string;
  /** Net amount the debtor owes the creditor after cancelling both ways. */
  amount: number;
  /** Gross amount the debtor owed the creditor before cancelling. */
  debtorGross: number;
  /** Gross amount the creditor owed the debtor — the part that cancelled out. */
  cancelledAmount: number;
  /** Expenses behind the debtor's gross total. */
  expenseCount: number;
};

/**
 * Pairwise debts with the two directions cancelled against each other
 * (netting). Only accepted, not-yet-sent shares count: a share still waiting
 * for approval is not a debt yet, a declined share never counts, and a share
 * whose payment is already sent (Payment pending) is never netted in. If
 * Uzair owes Sara Rs. 200 and Sara owes Uzair Rs. 300, the pair appears once:
 * Sara owes Uzair Rs. 100, with Rs. 200 cancelled both ways. A pair whose two
 * sides cancel exactly does not appear at all.
 */
function nettedPairDebts(detail: GroupDetail): NettedPair[] {
  type Dir = {
    fromId: number;
    fromName: string;
    toId: number;
    toName: string;
    amount: number;
    expenseCount: number;
  };
  const dirs = new Map<string, Dir>();
  for (const exp of detail.expenses) {
    if (exp.status === "cancelled") continue;
    for (const s of exp.shares) {
      if (s.is_payer) continue;
      if (s.accept_status !== "accepted" || s.pay_status !== "unpaid") continue;
      const key = `${s.member_id}->${exp.payer_member_id}`;
      const existing = dirs.get(key);
      if (existing) {
        existing.amount += s.share_amount;
        existing.expenseCount += 1;
      } else {
        dirs.set(key, {
          fromId: s.member_id,
          fromName: s.member_name,
          toId: exp.payer_member_id,
          toName: exp.payer_name,
          amount: s.share_amount,
          expenseCount: 1,
        });
      }
    }
  }
  const out: NettedPair[] = [];
  const seen = new Set<string>();
  for (const d of dirs.values()) {
    const pairKey = `${Math.min(d.fromId, d.toId)}-${Math.max(d.fromId, d.toId)}`;
    if (seen.has(pairKey)) continue;
    seen.add(pairKey);
    const reverse = dirs.get(`${d.toId}->${d.fromId}`);
    const reverseAmount = reverse?.amount ?? 0;
    if (d.amount === reverseAmount) continue;
    if (d.amount > reverseAmount) {
      out.push({
        debtorId: d.fromId,
        debtorName: d.fromName,
        creditorId: d.toId,
        creditorName: d.toName,
        amount: d.amount - reverseAmount,
        debtorGross: d.amount,
        cancelledAmount: reverseAmount,
        expenseCount: d.expenseCount,
      });
    } else if (reverse) {
      out.push({
        debtorId: reverse.fromId,
        debtorName: reverse.fromName,
        creditorId: reverse.toId,
        creditorName: reverse.toName,
        amount: reverseAmount - d.amount,
        debtorGross: reverseAmount,
        cancelledAmount: d.amount,
        expenseCount: reverse.expenseCount,
      });
    }
  }
  return out.sort((a, b) => b.amount - a.amount);
}

/* ----------------------------- Settle-up plan ----------------------------- */

type PlanTransfer = {
  fromId: number;
  fromName: string;
  toId: number;
  toName: string;
  amount: number;
};

/**
 * The fewest payments that clear the group, worked out from the netted
 * pair debts by cancelling chains: while someone both owes and is owed,
 * their in-edge and out-edge are replaced by a direct edge for the smaller
 * amount (Sara → Uzair and Uzair → Bilal becomes Sara → Bilal). What is
 * left is a set of payments where nobody both sends and receives, each one
 * backed by real chains in the pair graph — which is what makes every row
 * payable through the usual sent → pending → confirmed flow.
 */
function settleUpPlan(pairs: NettedPair[]): PlanTransfer[] {
  const key = (a: number, b: number) => `${a}->${b}`;
  const edges = new Map<string, PlanTransfer>();
  const addEdge = (fromId: number, fromName: string, toId: number, toName: string, amt: number) => {
    if (fromId === toId || amt <= 0) return;
    const revKey = key(toId, fromId);
    const rev = edges.get(revKey);
    if (rev) {
      if (rev.amount > amt) {
        rev.amount -= amt;
        return;
      }
      edges.delete(revKey);
      amt -= rev.amount;
      if (amt === 0) return;
    }
    const k = key(fromId, toId);
    const existing = edges.get(k);
    if (existing) existing.amount += amt;
    else edges.set(k, { fromId, fromName, toId, toName, amount: amt });
  };
  for (const p of pairs) {
    addEdge(p.debtorId, p.debtorName, p.creditorId, p.creditorName, p.amount);
  }
  for (;;) {
    const ids = new Set<number>();
    for (const e of edges.values()) {
      ids.add(e.fromId);
      ids.add(e.toId);
    }
    let reduced = false;
    for (const m of [...ids].sort((a, b) => a - b)) {
      const ins = [...edges.values()]
        .filter((e) => e.toId === m)
        .sort((x, y) => x.fromId - y.fromId);
      const outs = [...edges.values()]
        .filter((e) => e.fromId === m)
        .sort((x, y) => x.toId - y.toId);
      const inEdge = ins[0];
      const outEdge = outs[0];
      if (!inEdge || !outEdge) continue;
      const x = Math.min(inEdge.amount, outEdge.amount);
      inEdge.amount -= x;
      if (inEdge.amount === 0) edges.delete(key(inEdge.fromId, inEdge.toId));
      outEdge.amount -= x;
      if (outEdge.amount === 0) edges.delete(key(outEdge.fromId, outEdge.toId));
      addEdge(inEdge.fromId, inEdge.fromName, outEdge.toId, outEdge.toName, x);
      reduced = true;
      break;
    }
    if (!reduced) break;
  }
  return [...edges.values()].sort((a, b) => b.amount - a.amount);
}

type PendingSettle = {
  batch: string;
  kind: "plan" | "pair";
  fromId: number;
  fromName: string;
  toId: number;
  toName: string;
  /** The net amount that changed hands — what the receiver confirms. */
  amount: number;
};

/**
 * Payments already sent and waiting for the receiver's confirmation, of
 * both kinds: settle-up plan batches ("plan:…", possibly spanning several
 * pairs) and pair net batches. The amount is the sender's net position
 * reduction across the batch's shares — the same figure the server works
 * out when confirming.
 */
function pendingSettlePayments(detail: GroupDetail): PendingSettle[] {
  const byBatch = new Map<
    string,
    { batch: string; kind: "plan" | "pair"; fromId: number; toId: number; amount: number }
  >();
  for (const exp of detail.expenses) {
    if (exp.status === "cancelled") continue;
    for (const s of exp.shares) {
      if (s.net_batch === "" || s.pay_status !== "pending_confirmation") continue;
      let entry = byBatch.get(s.net_batch);
      if (!entry) {
        const parts = s.net_batch.split(":");
        entry =
          parts[0] === "plan"
            ? { batch: s.net_batch, kind: "plan", fromId: Number(parts[1]), toId: Number(parts[2]), amount: 0 }
            : { batch: s.net_batch, kind: "pair", fromId: Number(parts[0]), toId: Number(parts[1]), amount: 0 };
        byBatch.set(s.net_batch, entry);
      }
      if (s.member_id === entry.fromId) entry.amount += s.share_amount;
      else if (exp.payer_member_id === entry.fromId) entry.amount -= s.share_amount;
    }
  }
  const nameOf = (id: number) => detail.members.find((m) => m.id === id)?.name ?? "Member";
  return [...byBatch.values()]
    .filter((p) => Number.isFinite(p.fromId) && Number.isFinite(p.toId) && p.amount > 0)
    .map((p) => ({ ...p, fromName: nameOf(p.fromId), toName: nameOf(p.toId) }));
}

function SettlePlanSection({ detail }: { detail: GroupDetail }) {
  const queryClient = useQueryClient();
  const groupId = detail.group.id;
  const meId = detail.me_member_id;
  const [mode, setMode] = useState<"fewest" | "direct">("fewest");
  const [payFor, setPayFor] = useState<string | null>(null);
  const [error, setError] = useState("");

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["group", groupId] });
    void queryClient.invalidateQueries({ queryKey: ["groups"] });
  };
  const onDone = () => {
    setError("");
    setPayFor(null);
    invalidate();
  };

  const sendPlan = useMutation({
    mutationFn: async (t: PlanTransfer) =>
      await api.markPlanPaymentSent({ groupId, toMemberId: t.toId, amount: t.amount }),
    onSuccess: onDone,
    onError: (e) => setError(errText(e)),
  });
  const sendDirect = useMutation({
    mutationFn: async (t: PlanTransfer) =>
      await api.markNetPaymentSent({ groupId, otherMemberId: t.toId }),
    onSuccess: onDone,
    onError: (e) => setError(errText(e)),
  });
  const confirmPlan = useMutation({
    mutationFn: async (batch: string) => await api.confirmPlanPayment({ groupId, batch }),
    onSuccess: onDone,
    onError: (e) => setError(errText(e)),
  });
  const rejectPlan = useMutation({
    mutationFn: async (batch: string) => await api.rejectPlanPayment({ groupId, batch }),
    onSuccess: onDone,
    onError: (e) => setError(errText(e)),
  });
  const confirmDirect = useMutation({
    mutationFn: async (fromId: number) =>
      await api.confirmNetPayment({ groupId, otherMemberId: fromId }),
    onSuccess: onDone,
    onError: (e) => setError(errText(e)),
  });
  const rejectDirect = useMutation({
    mutationFn: async (fromId: number) =>
      await api.rejectNetPayment({ groupId, otherMemberId: fromId }),
    onSuccess: onDone,
    onError: (e) => setError(errText(e)),
  });
  const busy =
    sendPlan.isPending ||
    sendDirect.isPending ||
    confirmPlan.isPending ||
    rejectPlan.isPending ||
    confirmDirect.isPending ||
    rejectDirect.isPending;

  const pairs = nettedPairDebts(detail);
  const transfers: PlanTransfer[] =
    mode === "fewest"
      ? settleUpPlan(pairs)
      : pairs.map((p) => ({
          fromId: p.debtorId,
          fromName: p.debtorName,
          toId: p.creditorId,
          toName: p.creditorName,
          amount: p.amount,
        }));
  const pendings = pendingSettlePayments(detail);
  const allSettled = transfers.length === 0 && pendings.length === 0;

  const nameFor = (id: number, name: string) => (id === meId ? "You" : name);
  const toneFor = (t: { fromId: number; toId: number }) =>
    t.fromId === meId
      ? "text-[var(--bad)]"
      : t.toId === meId
        ? "text-[var(--good)]"
        : "";

  return (
    <section
      aria-label="Settle-up plan"
      className="card-shadow rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4"
    >
      <h2 className="font-ledger text-lg font-bold">Settle-up plan</h2>
      <div
        role="group"
        aria-label="How to settle"
        className="mt-3 grid grid-cols-2 gap-1 rounded-xl bg-[var(--surface-alt)] p-1"
      >
        {(
          [
            { key: "fewest", label: "Fewest payments" },
            { key: "direct", label: "Pay who you owe" },
          ] as const
        ).map((opt) => (
          <button
            key={opt.key}
            aria-pressed={mode === opt.key}
            onClick={() => {
              setMode(opt.key);
              setPayFor(null);
              setError("");
            }}
            className={`rounded-lg px-3 py-2 text-sm transition ${
              mode === opt.key
                ? "bg-[var(--surface)] font-semibold shadow-sm"
                : "font-medium text-[var(--dim)]"
            }`}
          >
            {opt.label}
          </button>
        ))}
      </div>

      {error && <p className="mt-3 text-sm text-[var(--bad)]">{error}</p>}

      {allSettled ? (
        <p className="mt-3 rounded-xl bg-[var(--good-soft)] p-3 text-sm font-medium text-[var(--good)]">
          All settled up
        </p>
      ) : (
        <div className="mt-3 space-y-2">
          {pendings.map((p) => {
            const rowKey = `pending-${p.batch}`;
            return (
              <div key={rowKey} className="rounded-xl bg-[var(--surface-alt)] px-3 py-3">
                <div className="flex items-center gap-2">
                  <p className="flex min-w-0 flex-1 items-center gap-1.5 text-sm font-semibold">
                    <span className="truncate">{nameFor(p.fromId, p.fromName)}</span>
                    <Icon d={I.arrowRight} className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                    <span className="truncate">{nameFor(p.toId, p.toName)}</span>
                  </p>
                  <span className="shrink-0 rounded-full bg-[var(--warn-soft)] px-2.5 py-1 text-xs font-semibold text-[var(--warn)]">
                    Pending
                  </span>
                  <p className={`font-ledger shrink-0 text-lg font-bold ${toneFor(p)}`}>
                    {rs(p.amount)}
                  </p>
                </div>
                {p.toId === meId && (
                  <div className="mt-2.5 flex gap-2">
                    <button
                      onClick={() =>
                        p.kind === "plan"
                          ? confirmPlan.mutate(p.batch)
                          : confirmDirect.mutate(p.fromId)
                      }
                      disabled={busy}
                      className="flex-1 rounded-xl bg-[var(--good)] px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-60"
                    >
                      Confirm received — {rs(p.amount)}
                    </button>
                    <button
                      onClick={() =>
                        p.kind === "plan"
                          ? rejectPlan.mutate(p.batch)
                          : rejectDirect.mutate(p.fromId)
                      }
                      disabled={busy}
                      className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 text-sm text-[var(--bad)] disabled:opacity-60"
                    >
                      Not received
                    </button>
                  </div>
                )}
                {p.fromId === meId && (
                  <p className="mt-2 inline-flex items-center gap-1.5 text-xs font-medium text-[var(--dim)]">
                    <Icon d={I.clock} className="h-3.5 w-3.5" /> Waiting for {p.toName} to confirm
                  </p>
                )}
              </div>
            );
          })}

          {transfers.map((t) => {
            const rowKey = `${mode}-${t.fromId}-${t.toId}`;
            const receiver = detail.members.find((m) => m.id === t.toId);
            const iSend = t.fromId === meId;
            return (
              <div key={rowKey} className="rounded-xl bg-[var(--surface-alt)] px-3 py-3">
                <div className="flex items-center gap-2">
                  <p className="flex min-w-0 flex-1 items-center gap-1.5 text-sm font-semibold">
                    <span className="truncate">{nameFor(t.fromId, t.fromName)}</span>
                    <Icon d={I.arrowRight} className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                    <span className="truncate">{nameFor(t.toId, t.toName)}</span>
                  </p>
                  <p className={`font-ledger shrink-0 text-lg font-bold ${toneFor(t)}`}>
                    {rs(t.amount)}
                  </p>
                </div>
                {iSend && (
                  <>
                    <button
                      onClick={() => setPayFor((v) => (v === rowKey ? null : rowKey))}
                      aria-expanded={payFor === rowKey}
                      className="mt-2.5 inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-[var(--accent)] bg-[var(--surface)] px-4 py-2.5 text-sm font-semibold text-[var(--accent)]"
                    >
                      <Icon d={I.wallet} className="h-4 w-4" />
                      {payFor === rowKey
                        ? "Hide pay details"
                        : `Pay ${t.toName} — Easypaisa number & QR code`}
                    </button>
                    {payFor === rowKey && receiver && (
                      <div className="mt-2">
                        <PayPanel
                          receiverName={receiver.name}
                          easypaisaNumber={receiver.easypaisa_number}
                          easypaisaName={receiver.easypaisa_name}
                          amount={t.amount}
                        />
                      </div>
                    )}
                    <button
                      onClick={() =>
                        mode === "fewest" ? sendPlan.mutate(t) : sendDirect.mutate(t)
                      }
                      disabled={busy}
                      className="mt-2 w-full rounded-xl bg-[var(--accent)] px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-60"
                    >
                      Mark payment sent — {rs(t.amount)}
                    </button>
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

/* ------------------------------ Person screen ------------------------------ */

type PairTxn = {
  expenseId: number;
  title: string;
  date: string;
  amount: number;
  /** "i-owe": I owe them for this share. "they-owe": they owe me. */
  direction: "i-owe" | "they-owe";
  acceptStatus: string;
  payStatus: string;
  disputeStatus: string;
  /** Net-settlement batch id ("debtor:creditor:ts"), "" when not in a batch. */
  netBatch: string;
};

/**
 * Every transaction between me and one other member: each expense where one
 * of us paid and the other has a share. Cancelled expenses are left out.
 */
function pairTransactions(detail: GroupDetail, otherId: number): PairTxn[] {
  const meId = detail.me_member_id;
  const out: PairTxn[] = [];
  if (meId == null) return out;
  for (const exp of detail.expenses) {
    if (exp.status === "cancelled") continue;
    if (exp.payer_member_id === otherId) {
      const mine = exp.shares.find((s) => s.member_id === meId && !s.is_payer);
      if (mine) {
        out.push({
          expenseId: exp.id,
          title: exp.title,
          date: exp.expense_date,
          amount: mine.share_amount,
          direction: "i-owe",
          acceptStatus: mine.accept_status,
          payStatus: mine.pay_status,
          disputeStatus: mine.dispute_status,
          netBatch: mine.net_batch,
        });
      }
    } else if (exp.payer_member_id === meId) {
      const theirs = exp.shares.find((s) => s.member_id === otherId && !s.is_payer);
      if (theirs) {
        out.push({
          expenseId: exp.id,
          title: exp.title,
          date: exp.expense_date,
          amount: theirs.share_amount,
          direction: "they-owe",
          acceptStatus: theirs.accept_status,
          payStatus: theirs.pay_status,
          disputeStatus: theirs.dispute_status,
          netBatch: theirs.net_batch,
        });
      }
    }
  }
  return out;
}

function txnStatusPill(t: PairTxn) {
  if (t.acceptStatus === "pending") {
    return (
      <span className="rounded-full bg-[var(--warn-soft)] px-2.5 py-1 text-xs font-semibold text-[var(--warn)]">
        To approve
      </span>
    );
  }
  if (t.acceptStatus === "declined" && t.disputeStatus === "pending") {
    return (
      <span className="rounded-full bg-[var(--warn-soft)] px-2.5 py-1 text-xs font-semibold text-[var(--warn)]">Declined · admin</span>
    );
  }
  if (t.acceptStatus === "declined" && t.disputeStatus === "decided_declined") {
    return (
      <span className="rounded-full bg-[var(--bad-soft)] px-2.5 py-1 text-xs font-semibold text-[var(--bad)]">Declined — admin agreed</span>
    );
  }
  if (t.acceptStatus === "declined") {
    return (
      <span className="rounded-full bg-[var(--bad-soft)] px-2.5 py-1 text-xs font-semibold text-[var(--bad)]">Declined</span>
    );
  }
  if (t.payStatus === "paid") {
    return (
      <span className="rounded-full bg-[var(--good-soft)] px-2.5 py-1 text-xs font-semibold text-[var(--good)]">Paid</span>
    );
  }
  if (t.payStatus === "pending_confirmation") {
    return (
      <span className="rounded-full bg-[var(--warn-soft)] px-2.5 py-1 text-xs font-semibold text-[var(--warn)]">Pending</span>
    );
  }
  return (
    <span className="rounded-full bg-[var(--accent-soft)] px-2.5 py-1 text-xs font-semibold text-[var(--accent)]">Open</span>
  );
}

/* ------------------------------ Pay panel ------------------------------ */
/*
 * The Pay view agreed with the user (2026-11-27): after a member accepts a
 * share, a Pay option shows the person they owe's Easypaisa number and a QR
 * code for that number and amount, so they can send the money in Easypaisa
 * themselves. There is deliberately no deep link that pays automatically —
 * after paying, the member still taps "I sent the payment", and the share
 * stays Payment pending until the receiver confirms it arrived.
 */
function PayPanel({
  receiverName,
  easypaisaNumber,
  easypaisaName,
  amount,
}: {
  receiverName: string;
  easypaisaNumber: string;
  easypaisaName: string;
  amount: number;
}) {
  const [qrUrl, setQrUrl] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!easypaisaNumber) {
      setQrUrl("");
      return;
    }
    let cancelled = false;
    const payload = [
      `Easypaisa number: ${easypaisaNumber}`,
      easypaisaName ? `Account name: ${easypaisaName}` : "",
      `Amount: Rs. ${amount}`,
    ]
      .filter(Boolean)
      .join("\n");
    QRCode.toDataURL(payload, { width: 264, margin: 1 })
      .then((url) => {
        if (!cancelled) setQrUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrUrl("");
      });
    return () => {
      cancelled = true;
    };
  }, [easypaisaNumber, easypaisaName, amount]);

  if (!easypaisaNumber) {
    return (
      <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3.5 text-sm">
        <p className="font-semibold">
          {receiverName} hasn't saved an Easypaisa number yet
        </p>
        <p className="mt-1 leading-relaxed text-[var(--dim)]">
          There's no number or QR code to show for them. Ask {receiverName} to
          add their Easypaisa number in the Members tab, or pay them another
          way — then tap “I sent the payment”. It still stays Payment pending
          until {receiverName} confirms it arrived.
        </p>
      </div>
    );
  }

  const copyNumber = async () => {
    try {
      await navigator.clipboard.writeText(easypaisaNumber);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-4">
      <div className="flex flex-wrap items-start gap-4">
        {qrUrl ? (
          <img
            src={qrUrl}
            alt={`QR code for ${receiverName}'s Easypaisa number ${easypaisaNumber}`}
            className="h-32 w-32 shrink-0 rounded-xl bg-white p-1.5 ring-1 ring-[var(--border)]"
          />
        ) : (
          <div className="flex h-32 w-32 shrink-0 items-center justify-center rounded-xl bg-white p-2 text-center text-xs text-[var(--dim)] ring-1 ring-[var(--border)]">
            QR code couldn't be made — use the number on the right.
          </div>
        )}
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1.5 text-xs font-semibold text-[var(--accent)]">
            <Icon d={I.wallet} className="h-4 w-4" /> Pay {receiverName} by Easypaisa
          </p>
          <p className="font-ledger mt-1.5 text-2xl font-bold tracking-wide">
            {easypaisaNumber}
          </p>
          {easypaisaName && (
            <p className="text-sm text-[var(--dim)]">Account name: {easypaisaName}</p>
          )}
          <p className="mt-1 text-sm font-semibold">Amount: {rs(amount)}</p>
          <button
            onClick={copyNumber}
            className="mt-2.5 inline-flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface-alt)] px-3 py-2 text-sm font-medium"
          >
            <Icon d={I.copy} className="h-4 w-4" />{" "}
            {copied ? "Number copied" : "Copy number"}
          </button>
        </div>
      </div>
      <p className="mt-3 text-xs leading-relaxed text-[var(--dim)]">
        Scan the QR code or enter the number in Easypaisa to send the money —
        this app can't open Easypaisa and pay for you. Once you've sent it, tap
        “I sent the payment”; it stays Payment pending until {receiverName}{" "}
        confirms it arrived.
      </p>
    </div>
  );
}

function PersonScreen({
  groupId,
  memberId,
  fromSection,
  fromPersonId,
  go,
}: {
  groupId: number;
  memberId: number;
  /** The Balances section this page was opened from, if any. Back returns
   * there with the section still expanded and scrolled into view. */
  fromSection?: BalanceSection;
  /** The person page this one was opened from, if any (your own page's
   * "With each person" list). Back returns to that page first. */
  fromPersonId?: number;
  go: (r: Route) => void;
}) {
  const queryClient = useQueryClient();
  const detail = useQuery({ queryKey: ["group", groupId], queryFn: () => api.getGroup({ groupId }) });
  const [error, setError] = useState("");
  const [showPay, setShowPay] = useState(false);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["group", groupId] });
    void queryClient.invalidateQueries({ queryKey: ["groups"] });
  };

  const sendNet = useMutation({
    mutationFn: async () => await api.markNetPaymentSent({ groupId, otherMemberId: memberId }),
    onSuccess: () => {
      setError("");
      setShowPay(false);
      invalidate();
    },
    onError: (e) => setError(errText(e)),
  });
  const confirmNet = useMutation({
    mutationFn: async () => await api.confirmNetPayment({ groupId, otherMemberId: memberId }),
    onSuccess: () => {
      setError("");
      invalidate();
    },
    onError: (e) => setError(errText(e)),
  });
  const rejectNet = useMutation({
    mutationFn: async () => await api.rejectNetPayment({ groupId, otherMemberId: memberId }),
    onSuccess: () => {
      setError("");
      invalidate();
    },
    onError: (e) => setError(errText(e)),
  });
  const confirmTotal = useMutation({
    mutationFn: async () => await api.confirmPairPayment({ groupId, otherMemberId: memberId }),
    onSuccess: () => {
      setError("");
      invalidate();
    },
    onError: (e) => setError(errText(e)),
  });
  const rejectTotal = useMutation({
    mutationFn: async () => await api.rejectPairPayment({ groupId, otherMemberId: memberId }),
    onSuccess: () => {
      setError("");
      invalidate();
    },
    onError: (e) => setError(errText(e)),
  });

  const back = () =>
    fromPersonId != null
      ? go({ name: "person", groupId, memberId: fromPersonId, fromSection })
      : go({ name: "group", groupId, tab: "balances", focusSection: fromSection });

  if (detail.isPending) {
    return (
      <div className="px-4 pt-6">
        <p className="text-sm text-[var(--dim)]">Loading…</p>
      </div>
    );
  }
  if (detail.error || !detail.data) {
    return (
      <div className="px-4 pt-4">
        <ScreenHeader
          title="Person"
          onBack={back}
          backLabel={fromPersonId != null ? "Back" : "Balances"}
        />
        <p className="text-sm text-[var(--bad)]">
          {detail.error ? errText(detail.error) : "Group not found."}
        </p>
      </div>
    );
  }

  const d = detail.data;
  const member = d.members.find((m) => m.id === memberId);
  if (!member) {
    return (
      <div className="px-4 pt-4">
        <ScreenHeader
          title="Person"
          onBack={back}
          backLabel={fromPersonId != null ? "Back" : "Balances"}
        />
        <p className="text-sm text-[var(--dim)]">That member is no longer in this group.</p>
      </div>
    );
  }

  const isSelf = memberId === d.me_member_id;
  const firstName = member.name.split(/\s+/)[0] ?? member.name;
  const txns = isSelf ? [] : pairTransactions(d, memberId);
  const open = txns.filter((t) => t.acceptStatus === "accepted" && t.payStatus !== "paid");
  const iOwe = open.filter((t) => t.direction === "i-owe");
  const theyOwe = open.filter((t) => t.direction === "they-owe");
  const iOweTotal = iOwe.reduce((s, t) => s + t.amount, 0);
  const theyOweTotal = theyOwe.reduce((s, t) => s + t.amount, 0);
  // Netting works only on accepted shares whose payment has not been sent
  // yet: a share already marked Payment pending is never netted in.
  const iOweUnpaid = iOwe.filter((t) => t.payStatus === "unpaid");
  const theyOweUnpaid = theyOwe.filter((t) => t.payStatus === "unpaid");
  const iOweUnpaidTotal = iOweUnpaid.reduce((s, t) => s + t.amount, 0);
  const theyOweUnpaidTotal = theyOweUnpaid.reduce((s, t) => s + t.amount, 0);
  const cancelledOut = Math.min(iOweUnpaidTotal, theyOweUnpaidTotal);
  const net = iOweUnpaidTotal - theyOweUnpaidTotal;
  const iOweSentTotal = iOwe
    .filter((t) => t.payStatus === "pending_confirmation" && t.netBatch === "")
    .reduce((s, t) => s + t.amount, 0);
  const theyOweSent = theyOwe.filter(
    (t) => t.payStatus === "pending_confirmation" && t.netBatch === "",
  );
  const theyOweSentTotal = theyOweSent.reduce((s, t) => s + t.amount, 0);
  // An open net settlement between us: shares in both directions riding on
  // one confirmation of the net difference. Settle-up plan batches
  // ("plan:…") can also hold shares between us when a chain passes through
  // this pair, but those are answered from the Settle-up plan in Balances,
  // never from here — only this pair's own net batches count.
  const batchTxns = open.filter(
    (t) => t.netBatch !== "" && !t.netBatch.startsWith("plan:"),
  );
  const batchMineTotal = batchTxns
    .filter((t) => t.direction === "i-owe")
    .reduce((s, t) => s + t.amount, 0);
  const batchTheirsTotal = batchTxns
    .filter((t) => t.direction === "they-owe")
    .reduce((s, t) => s + t.amount, 0);
  const batchNet = batchMineTotal - batchTheirsTotal;
  const batchCancelled = Math.min(batchMineTotal, batchTheirsTotal);
  const pendingMine = txns.filter((t) => t.direction === "i-owe" && t.acceptStatus === "pending");
  const pendingTheirs = txns.filter((t) => t.direction === "they-owe" && t.acceptStatus === "pending");
  const pendingMineTotal = pendingMine.reduce((s, t) => s + t.amount, 0);
  const pendingTheirsTotal = pendingTheirs.reduce((s, t) => s + t.amount, 0);

  const theirBalance = d.balances.find((b) => b.member_id === memberId);
  const theirPairs = nettedPairDebts(d).filter(
    (p) => p.debtorId === memberId || p.creditorId === memberId,
  );
  const myPairs = nettedPairDebts(d).filter(
    (p) => p.debtorId === d.me_member_id || p.creditorId === d.me_member_id,
  );
  const myBalance = d.balances.find((b) => b.member_id === d.me_member_id);
  const prevMember =
    fromPersonId != null ? d.members.find((m) => m.id === fromPersonId) : undefined;

  return (
    <div>
      {/* Header band */}
      <div className="rounded-b-[28px] bg-[var(--band)] px-5 pb-6 pt-5 text-[var(--band-text)]">
        <button
          onClick={back}
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-[var(--band-dim)]"
        >
          <Icon d={I.back} className="h-4 w-4" />{" "}
          {prevMember ? prevMember.name : `${d.group.name} · Balances`}
        </button>
        <div className="mt-3 flex items-center gap-3">
          <Avatar name={member.name} size="lg" />
          <div className="min-w-0">
            <h1 className="font-ledger text-2xl font-bold leading-tight">
              {member.name}
              {isSelf && <span className="ml-2 align-middle text-base font-semibold text-[var(--band-dim)]">(you)</span>}
            </h1>
            <p className="text-sm text-[var(--band-dim)]">
              {member.role === "admin" ? "Group admin" : "Member"}
              {member.easypaisa_number
                ? ` · Easypaisa ${member.easypaisa_number}${member.easypaisa_name ? ` (${member.easypaisa_name})` : ""}`
                : ""}
            </p>
          </div>
        </div>
        {!isSelf && (
          <div className="mt-4 rounded-2xl bg-white/10 px-4 py-3">
            {net > 0 && (
              <p className="font-ledger text-2xl font-bold">You owe {firstName} {rs(net)}</p>
            )}
            {net < 0 && (
              <p className="font-ledger text-2xl font-bold">{firstName} owes you {rs(-net)}</p>
            )}
            {net === 0 && batchTxns.length > 0 && batchNet > 0 && (
              <p className="font-ledger text-2xl font-bold">
                Net payment of {rs(batchNet)} on its way to {firstName}
              </p>
            )}
            {net === 0 && batchTxns.length > 0 && batchNet < 0 && (
              <p className="font-ledger text-2xl font-bold">
                {firstName} sent you a net payment of {rs(-batchNet)}
              </p>
            )}
            {net === 0 && batchTxns.length === 0 && iOweUnpaidTotal + theyOweUnpaidTotal > 0 && (
              <p className="font-ledger text-2xl font-bold">You and {firstName} cancel out</p>
            )}
            {net === 0 &&
              batchTxns.length === 0 &&
              iOweUnpaidTotal + theyOweUnpaidTotal === 0 &&
              iOweTotal + theyOweTotal > 0 && (
                <p className="font-ledger text-2xl font-bold">
                  Nothing left to pay {firstName}
                </p>
              )}
            {net === 0 &&
              batchTxns.length === 0 &&
              iOweUnpaidTotal + theyOweUnpaidTotal === 0 &&
              iOweTotal + theyOweTotal === 0 && (
                <p className="font-ledger text-2xl font-bold">Nothing open with {firstName}</p>
              )}
          </div>
        )}
        {isSelf && (
          <div className="mt-4 rounded-2xl bg-white/10 px-4 py-3">
            <p className="font-ledger text-2xl font-bold">
              {myBalance && myBalance.owed_to_them - myBalance.owes > 0
                ? `You are owed ${rs(myBalance.owed_to_them - myBalance.owes)} overall`
                : myBalance && myBalance.owes - myBalance.owed_to_them > 0
                  ? `You owe ${rs(myBalance.owes - myBalance.owed_to_them)} overall`
                  : "You're settled up overall"}
            </p>
          </div>
        )}
      </div>

      <div className="space-y-4 px-4 pb-10 pt-4">
        {error && <p className="text-sm text-[var(--bad)]">{error}</p>}

        {isSelf ? (
          <section
            aria-label="Your combined balance with each person"
            className="card-shadow rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4"
          >
            <h2 className="font-ledger text-lg font-bold">With each person</h2>
            {myPairs.length === 0 ? (
              <p className="mt-2 text-sm text-[var(--dim)]">
                No open debts with anyone right now.
              </p>
            ) : (
              <div className="mt-2 divide-y divide-[var(--border)]">
                {myPairs.map((p) => {
                  const otherIsDebtor = p.debtorId !== d.me_member_id;
                  const otherId = otherIsDebtor ? p.debtorId : p.creditorId;
                  const otherName = otherIsDebtor ? p.debtorName : p.creditorName;
                  return (
                    <button
                      key={`${p.debtorId}-${p.creditorId}`}
                      onClick={() =>
                        go({
                          name: "person",
                          groupId,
                          memberId: otherId,
                          fromSection,
                          fromPersonId: memberId,
                        })
                      }
                      className="flex w-full items-center gap-2.5 py-3 text-left"
                    >
                      <Avatar name={otherName} size="sm" />
                      <p className="min-w-0 flex-1 text-sm">
                        <span className="font-semibold">{otherName}</span>
                        <span className="block text-xs text-[var(--dim)]">
                          {otherIsDebtor
                            ? `${otherName} owes you`
                            : `You owe ${otherName}`}
                          {` · ${p.expenseCount} ${p.expenseCount === 1 ? "expense" : "expenses"}`}
                          {p.cancelledAmount > 0 &&
                            ` · ${rs(p.cancelledAmount)} cancelled`}
                        </span>
                      </p>
                      <span className="font-ledger shrink-0 font-bold">{rs(p.amount)}</span>
                      <Icon d={I.chevron} className="h-4 w-4 shrink-0 text-[var(--dim)]" />
                    </button>
                  );
                })}
              </div>
            )}
          </section>
        ) : (
          <>
            {/* Combined totals, netted + settle in one payment */}
            <section
              aria-label={`Combined with ${member.name}`}
              className="card-shadow rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4"
            >
              <h2 className="font-ledger text-lg font-bold">Net</h2>
              <div className="mt-3 space-y-2 rounded-xl bg-[var(--surface-alt)] px-3 py-3">
                <div className="flex items-baseline justify-between gap-3">
                  <p className="text-sm">You owe {firstName}</p>
                  <p className="font-ledger shrink-0 text-lg font-bold">{rs(iOweUnpaidTotal)}</p>
                </div>
                <div className="flex items-baseline justify-between gap-3">
                  <p className="text-sm">{firstName} owes you</p>
                  <p className="font-ledger shrink-0 text-lg font-bold">{rs(theyOweUnpaidTotal)}</p>
                </div>
                {cancelledOut > 0 && (
                  <p className="font-ledger text-center text-base font-bold">
                    {rs(Math.max(iOweUnpaidTotal, theyOweUnpaidTotal))} −{" "}
                    {rs(cancelledOut)} = {rs(Math.abs(net))}
                  </p>
                )}
                <div className="flex items-baseline justify-between gap-3 border-t border-[var(--border)] pt-2">
                  <p className="text-sm font-semibold">
                    {net > 0 && <>Net — you pay {firstName}</>}
                    {net < 0 && <>Net — {firstName} pays you</>}
                    {net === 0 && iOweUnpaidTotal + theyOweUnpaidTotal > 0 && (
                      <>Net — cancels out</>
                    )}
                    {net === 0 && iOweUnpaidTotal + theyOweUnpaidTotal === 0 && (
                      <>Net — nothing open</>
                    )}
                  </p>
                  <p className="font-ledger shrink-0 text-xl font-bold">
                    {rs(Math.abs(net))}
                  </p>
                </div>
              </div>

              {batchTxns.length > 0 && (
                <div className="mt-3 rounded-xl border border-[var(--warn)] bg-[var(--warn-soft)] px-3 py-3">
                  {batchNet > 0 ? (
                    <>
                      <p className="text-sm font-semibold">
                        You sent {firstName} a net payment of {rs(batchNet)}
                      </p>
                      <p className="mt-1 text-xs">
                        {batchTxns.length}{" "}
                        {batchTxns.length === 1 ? "share" : "shares"} · both ways
                        {batchCancelled > 0 && ` · ${rs(batchCancelled)} cancelled`}
                      </p>
                    </>
                  ) : (
                    <>
                      <p className="text-sm font-semibold">
                        {firstName} sent you a net payment of {rs(-batchNet)}
                      </p>
                      <p className="mt-1 text-xs">
                        {batchTxns.length}{" "}
                        {batchTxns.length === 1 ? "share" : "shares"} · both ways
                        {batchCancelled > 0 && ` · ${rs(batchCancelled)} cancelled`}
                      </p>
                      <div className="mt-2 flex gap-2">
                        <button
                          onClick={() => confirmNet.mutate()}
                          disabled={confirmNet.isPending || rejectNet.isPending}
                          className="flex-1 rounded-xl bg-[var(--good)] px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-60"
                        >
                          {confirmNet.isPending
                            ? "Confirming…"
                            : `Confirm net payment received — ${rs(-batchNet)}`}
                        </button>
                        <button
                          onClick={() => rejectNet.mutate()}
                          disabled={confirmNet.isPending || rejectNet.isPending}
                          className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 text-sm text-[var(--bad)] disabled:opacity-60"
                        >
                          Not received
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )}

              {batchTxns.length === 0 && net > 0 && (
                <>
                  <button
                    onClick={() => setShowPay((v) => !v)}
                    aria-expanded={showPay}
                    className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-[var(--accent)] bg-[var(--surface)] px-4 py-3 font-semibold text-[var(--accent)]"
                  >
                    <Icon d={I.wallet} className="h-5 w-5" />{" "}
                    {showPay
                      ? "Hide pay details"
                      : `Pay ${firstName} — Easypaisa number & QR code`}
                  </button>
                  {showPay && (
                    <div className="mt-2">
                      <PayPanel
                        receiverName={member.name}
                        easypaisaNumber={member.easypaisa_number}
                        easypaisaName={member.easypaisa_name}
                        amount={net}
                      />
                    </div>
                  )}
                  <button
                    onClick={() => sendNet.mutate()}
                    disabled={sendNet.isPending}
                    className="mt-3 w-full rounded-xl bg-[var(--accent)] px-4 py-3 font-semibold text-white disabled:opacity-60"
                  >
                    {sendNet.isPending
                      ? "Marking sent…"
                      : `Mark net payment sent — ${rs(net)}`}
                  </button>
                </>
              )}

              {batchTxns.length === 0 && net < 0 && (
                <p className="mt-3 text-xs text-[var(--dim)]">
                  {firstName} pays the net — {rs(-net)}.
                </p>
              )}

              {batchTxns.length === 0 &&
                net === 0 &&
                iOweUnpaidTotal + theyOweUnpaidTotal > 0 && (
                  <>
                    <button
                      onClick={() => sendNet.mutate()}
                      disabled={sendNet.isPending}
                      className="mt-3 w-full rounded-xl bg-[var(--accent)] px-4 py-3 font-semibold text-white disabled:opacity-60"
                    >
                      {sendNet.isPending
                        ? "Settling…"
                        : "Settle the cancellation — no payment needed"}
                    </button>
                    <p className="mt-2 text-xs text-[var(--dim)]">
                      Equal both ways — no payment needed.
                    </p>
                  </>
                )}

              {theyOweSentTotal > 0 && (
                <div className="mt-3 rounded-xl bg-[var(--surface-alt)] px-3 py-3">
                  <p className="text-sm font-semibold">
                    {firstName} sent you {rs(theyOweSentTotal)} — Pending
                  </p>
                  <div className="mt-2 flex gap-2">
                    <button
                      onClick={() => confirmTotal.mutate()}
                      disabled={confirmTotal.isPending || rejectTotal.isPending}
                      className="flex-1 rounded-xl bg-[var(--good)] px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-60"
                    >
                      {confirmTotal.isPending
                        ? "Confirming…"
                        : `Confirm total received — ${rs(theyOweSentTotal)}`}
                    </button>
                    <button
                      onClick={() => rejectTotal.mutate()}
                      disabled={confirmTotal.isPending || rejectTotal.isPending}
                      className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 text-sm text-[var(--bad)] disabled:opacity-60"
                    >
                      Not received
                    </button>
                  </div>
                </div>
              )}
              {iOweSentTotal > 0 && (
                <p className="mt-3 text-xs font-medium text-[var(--warn)]">
                  You sent {firstName} {rs(iOweSentTotal)} — Pending.
                </p>
              )}

              {(pendingMineTotal > 0 || pendingTheirsTotal > 0) && (
                <p className="mt-3 text-xs text-[var(--dim)]">
                  To approve — not in net:{" "}
                  {pendingMineTotal > 0 && `you ${rs(pendingMineTotal)}`}
                  {pendingMineTotal > 0 && pendingTheirsTotal > 0 && " · "}
                  {pendingTheirsTotal > 0 && `${firstName} ${rs(pendingTheirsTotal)}`}
                </p>
              )}
            </section>

            {/* Breakdown */}
            <section
              aria-label={`Breakdown with ${member.name}`}
              className="card-shadow rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4"
            >
              <h2 className="font-ledger text-lg font-bold">Where it comes from</h2>
              {txns.length === 0 ? (
                <p className="mt-3 text-sm text-[var(--dim)]">
                  No expenses yet.
                </p>
              ) : (
                <div className="mt-1 divide-y divide-[var(--border)]">
                  {txns.map((t) => (
                    <div
                      key={`${t.expenseId}-${t.direction}`}
                      className="flex items-center gap-2 py-2.5"
                    >
                      <p className="min-w-0 flex-1 text-sm leading-snug">
                        <span className="font-semibold">{t.title}</span>
                        <span className="text-[var(--dim)]">
                          {" "}· {shortDate(t.date)} ·{" "}
                          {t.direction === "i-owe"
                            ? `You owe ${firstName}`
                            : `${firstName} owes you`}
                        </span>
                      </p>
                      <span className="shrink-0">{txnStatusPill(t)}</span>
                      <p className="font-ledger w-20 shrink-0 text-right font-bold">
                        {rs(t.amount)}
                      </p>
                    </div>
                  ))}
                </div>
              )}
              <button
                onClick={() => go({ name: "group", groupId, tab: "expenses" })}
                className="mt-2 inline-flex items-center gap-1 text-sm font-semibold text-[var(--accent)]"
              >
                Expenses tab <Icon d={I.arrowRight} className="h-4 w-4" />
              </button>
            </section>

            {/* Them in this group */}
            <section
              aria-label={`${member.name} in this group`}
              className="card-shadow rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4"
            >
              <h2 className="font-ledger text-lg font-bold">{firstName} in this group</h2>
              <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-[var(--dim)]">
                <span>Owes everyone: {rs(theirBalance?.owes ?? 0)}</span>
                <span>Owed by everyone: {rs(theirBalance?.owed_to_them ?? 0)}</span>
              </div>
              {theirPairs.length > 0 && (
                <div className="mt-2 divide-y divide-[var(--border)]">
                  {theirPairs.map((p) => (
                    <div
                      key={`${p.debtorId}-${p.creditorId}`}
                      className="flex items-center gap-2 py-2.5 text-sm"
                    >
                      <p className="min-w-0 flex-1">
                        <span className="font-semibold">{p.debtorName}</span> owes{" "}
                        <span className="font-semibold">{p.creditorName}</span>
                        <span className="block text-xs text-[var(--dim)]">
                          {p.expenseCount} {p.expenseCount === 1 ? "expense" : "expenses"}
                          {p.cancelledAmount > 0 &&
                            ` · ${rs(p.cancelledAmount)} cancelled`}
                        </span>
                      </p>
                      <p className="font-ledger shrink-0 font-bold">{rs(p.amount)}</p>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  );
}

/* --------------------------------- Expenses -------------------------------- */

function ShareRow({
  expense,
  share,
  actingId,
  payer,
  groupId,
  adminName,
  viewerIsAdmin,
  onError,
}: {
  expense: Expense;
  share: Expense["shares"][number];
  actingId: number | null;
  payer: Member | undefined;
  groupId: number;
  adminName: string;
  viewerIsAdmin: boolean;
  onError: (msg: string) => void;
}) {
  const queryClient = useQueryClient();
  const [showPay, setShowPay] = useState(false);
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["group", groupId] });
    void queryClient.invalidateQueries({ queryKey: ["groups"] });
  };

  const act = useMutation({
    mutationFn: async (kind: string) => {
      if (kind === "accept") return await api.acceptShare({ shareId: share.id });
      if (kind === "decline") return await api.declineShare({ shareId: share.id });
      if (kind === "sent") return await api.markPaymentSent({ shareId: share.id });
      if (kind === "remind") return await api.sendReminder({ shareId: share.id });
      if (kind === "confirm") return await api.confirmPayment({ shareId: share.id });
      if (kind === "escalate") return await api.escalateShareToAdmin({ shareId: share.id });
      if (kind === "decide-owed")
        return await api.decideShareDispute({ shareId: share.id, countsAsOwed: true });
      if (kind === "decide-declined")
        return await api.decideShareDispute({ shareId: share.id, countsAsOwed: false });
      return await api.rejectPayment({ shareId: share.id });
    },
    onSuccess: () => invalidate(),
    onError: (e) => onError(errText(e)),
  });

  const isMine = actingId === share.member_id;
  const isPayerActing = actingId === expense.payer_member_id;
  const cancelled = expense.status === "cancelled";

  // Per-viewer colouring: only the signed-in viewer's OWN row in this expense
  // is coloured. Red while their share is unpaid — including while it is
  // still waiting for their approval (before they accept it) — green on the
  // payer's own row while accepted shares are still owed to them, and neutral
  // once paid, or when the share is declined or the expense is cancelled.
  // Every other member's row stays neutral, so each person sees only their
  // own line coloured when they open the expense.
  const myTone: "owe" | "owed" | "neutral" =
    !isMine || cancelled
      ? "neutral"
      : share.is_payer
        ? expense.shares.some(
            (s) => !s.is_payer && s.accept_status === "accepted" && s.pay_status !== "paid",
          )
          ? "owed"
          : "neutral"
        : share.accept_status !== "declined" && share.pay_status !== "paid"
          ? "owe"
          : "neutral";
  const myToneText =
    myTone === "owe"
      ? "text-[var(--bad)]"
      : myTone === "owed"
        ? "text-[var(--good)]"
        : "";

  const pillBase =
    "inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold";
  let statusPill: ReactNode;
  if (share.is_payer) {
    statusPill = (
      <span className={`${pillBase} bg-[var(--surface)] text-[var(--dim)] ring-1 ring-[var(--border)]`}>
        <Icon d={I.wallet} className="h-3.5 w-3.5" /> Paid this
      </span>
    );
  } else if (share.accept_status === "pending") {
    statusPill = (
      <span className={`${pillBase} bg-[var(--warn-soft)] text-[var(--warn)]`}>
        <Icon d={I.clock} className="h-3.5 w-3.5" /> To approve
      </span>
    );
  } else if (share.accept_status === "declined" && share.dispute_status === "pending") {
    statusPill = (
      <span className={`${pillBase} bg-[var(--warn-soft)] text-[var(--warn)]`}>
        <Icon d={I.shield} className="h-3.5 w-3.5" /> Declined — with the admin
      </span>
    );
  } else if (share.accept_status === "declined" && share.dispute_status === "decided_declined") {
    statusPill = (
      <span className={`${pillBase} bg-[var(--bad-soft)] text-[var(--bad)]`}>
        <Icon d={I.shield} className="h-3.5 w-3.5" /> Declined — admin agreed
      </span>
    );
  } else if (share.accept_status === "declined") {
    statusPill = (
      <span className={`${pillBase} bg-[var(--bad-soft)] text-[var(--bad)]`}>
        <Icon d={I.x} className="h-3.5 w-3.5" /> Declined
      </span>
    );
  } else if (share.pay_status === "paid") {
    statusPill = (
      <span className={`${pillBase} bg-[var(--good-soft)] text-[var(--good)]`}>
        <Icon d={I.check} className="h-3.5 w-3.5" /> Paid
      </span>
    );
  } else if (share.pay_status === "pending_confirmation" && share.net_batch.startsWith("plan:")) {
    statusPill = (
      <span className={`${pillBase} bg-[var(--warn-soft)] text-[var(--warn)]`}>
        <Icon d={I.clock} className="h-3.5 w-3.5" /> Payment pending — settle-up plan
      </span>
    );
  } else if (share.pay_status === "pending_confirmation" && share.net_batch !== "") {
    statusPill = (
      <span className={`${pillBase} bg-[var(--warn-soft)] text-[var(--warn)]`}>
        <Icon d={I.clock} className="h-3.5 w-3.5" /> Payment pending — net payment
      </span>
    );
  } else if (share.pay_status === "pending_confirmation") {
    statusPill = (
      <span className={`${pillBase} bg-[var(--warn-soft)] text-[var(--warn)]`}>
        <Icon d={I.clock} className="h-3.5 w-3.5" /> Payment pending
      </span>
    );
  } else {
    statusPill = (
      <span className={`${pillBase} bg-[var(--accent-soft)] text-[var(--accent-strong)]`}>
        <Icon d={I.arrowUpRight} className="h-3.5 w-3.5" /> Owes {expense.payer_name}
      </span>
    );
  }

  return (
    <div className="rounded-2xl bg-[var(--surface-alt)] p-3.5 ring-1 ring-[var(--border)] sm:p-4">
      <div className="flex items-center gap-3">
        <Avatar name={share.member_name} />
        <div className="min-w-0 flex-1">
          <p className={`truncate text-base font-semibold ${myToneText}`}>
            {share.member_name}
            {isMine && (
              <span
                className={`ml-1.5 text-xs font-semibold ${myToneText || "text-[var(--accent)]"}`}
              >
                (you)
              </span>
            )}
          </p>
          {!share.is_payer && share.accept_status === "accepted" && share.pay_status !== "paid" && payer?.easypaisa_number && (
            <p
              className={`mt-0.5 flex items-center gap-1 text-xs ${myTone === "owe" ? "text-[var(--bad)]" : "text-[var(--dim)]"}`}
            >
              <Icon d={I.wallet} className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">
                Send to {payer.name}'s Easypaisa: {payer.easypaisa_number}
                {payer.easypaisa_name ? ` (${payer.easypaisa_name})` : ""}
              </span>
            </p>
          )}
          {!share.is_payer && share.dispute_status === "decided_owed" && (
            <p className="mt-0.5 text-xs text-[var(--dim)]">
              {adminName} (admin) decided this share counts
            </p>
          )}
        </div>
        <p className={`font-ledger shrink-0 text-xl font-bold ${myToneText}`}>
          {rs(share.share_amount)}
        </p>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {statusPill}
        {!cancelled && share.accept_status === "pending" && isMine && (
          <>
            <button
              onClick={() => act.mutate("accept")}
              disabled={act.isPending}
              className="rounded-xl bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-white shadow-sm disabled:opacity-60"
            >
              Accept
            </button>
            <button
              onClick={() => act.mutate("decline")}
              disabled={act.isPending}
              className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-sm font-medium text-[var(--bad)] disabled:opacity-60"
            >
              Decline
            </button>
          </>
        )}
        {!cancelled && share.accept_status === "pending" && !isMine && (
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--dim)]">
            <Icon d={I.clock} className="h-3.5 w-3.5" /> Waiting for {share.member_name}
          </span>
        )}
        {!cancelled && share.accept_status === "accepted" && share.pay_status === "unpaid" && isMine && (
          <>
            <button
              onClick={() => setShowPay((v) => !v)}
              aria-expanded={showPay}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--accent)] bg-[var(--surface)] px-4 py-2 text-sm font-semibold text-[var(--accent)]"
            >
              <Icon d={I.wallet} className="h-4 w-4" />{" "}
              {showPay ? "Hide pay details" : `Pay ${expense.payer_name}`}
            </button>
            <button
              onClick={() => act.mutate("sent")}
              disabled={act.isPending}
              className="rounded-xl bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-white shadow-sm disabled:opacity-60"
            >
              I sent the payment
            </button>
          </>
        )}
        {!cancelled && share.accept_status === "accepted" && share.pay_status === "unpaid" && isPayerActing && !share.is_payer && (
          share.reminder_sent_at ? (
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--dim)]">
              <Icon d={I.bell} className="h-3.5 w-3.5" /> Reminder sent
            </span>
          ) : (
            <button
              onClick={() => act.mutate("remind")}
              disabled={act.isPending}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-sm font-medium disabled:opacity-60"
            >
              <Icon d={I.bell} className="h-4 w-4" /> Remind
            </button>
          )
        )}
        {!cancelled && share.accept_status === "accepted" && share.pay_status === "unpaid" && isMine && !share.is_payer && share.reminder_sent_at && (
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--warn)]">
            <Icon d={I.bell} className="h-3.5 w-3.5" /> {expense.payer_name} sent a reminder
          </span>
        )}
        {!cancelled && share.accept_status === "accepted" && share.pay_status === "pending_confirmation" && share.net_batch.startsWith("plan:") && (
          <span className="text-xs leading-relaxed text-[var(--dim)]">
            Part of a settle-up plan payment — it settles from the Settle-up plan in the Balances tab
          </span>
        )}
        {!cancelled && share.accept_status === "accepted" && share.pay_status === "pending_confirmation" && share.net_batch !== "" && !share.net_batch.startsWith("plan:") && (
          <span className="text-xs leading-relaxed text-[var(--dim)]">
            Part of a net payment between {share.member_name} and {expense.payer_name} — it settles from the Balances tab
          </span>
        )}
        {!cancelled && share.accept_status === "accepted" && share.pay_status === "pending_confirmation" && share.net_batch === "" && isPayerActing && (
          <>
            <button
              onClick={() => act.mutate("confirm")}
              disabled={act.isPending}
              className="rounded-xl bg-[var(--good)] px-4 py-2 text-sm font-semibold text-white shadow-sm disabled:opacity-60"
            >
              Confirm received
            </button>
            <button
              onClick={() => act.mutate("reject")}
              disabled={act.isPending}
              className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-sm font-medium text-[var(--bad)] disabled:opacity-60"
            >
              Not received
            </button>
          </>
        )}
        {!cancelled && share.accept_status === "accepted" && share.pay_status === "pending_confirmation" && share.net_batch === "" && !isPayerActing && (
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--dim)]">
            <Icon d={I.clock} className="h-3.5 w-3.5" /> Waiting for {expense.payer_name} to confirm
          </span>
        )}
        {!cancelled && share.accept_status === "declined" && share.dispute_status === "none" && isPayerActing && (
          <button
            onClick={() => act.mutate("escalate")}
            disabled={act.isPending}
            className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-sm font-medium disabled:opacity-60"
          >
            Ask {adminName} (admin) to decide
          </button>
        )}
        {!cancelled && share.accept_status === "declined" && share.dispute_status === "none" && !isPayerActing && (
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--dim)]">
            <Icon d={I.shield} className="h-3.5 w-3.5" /> {expense.payer_name} can ask the admin to decide
          </span>
        )}
        {!cancelled && share.dispute_status === "pending" && viewerIsAdmin && (
          <>
            <button
              onClick={() => act.mutate("decide-owed")}
              disabled={act.isPending}
              className="rounded-xl bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-white shadow-sm disabled:opacity-60"
            >
              It counts — {share.member_name} owes it
            </button>
            <button
              onClick={() => act.mutate("decide-declined")}
              disabled={act.isPending}
              className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-sm font-medium text-[var(--bad)] disabled:opacity-60"
            >
              Keep it declined
            </button>
          </>
        )}
        {!cancelled && share.dispute_status === "pending" && !viewerIsAdmin && (
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--dim)]">
            <Icon d={I.clock} className="h-3.5 w-3.5" /> Waiting for {adminName} (admin) to decide
          </span>
        )}
      </div>
      {showPay &&
        !cancelled &&
        share.accept_status === "accepted" &&
        share.pay_status === "unpaid" &&
        isMine &&
        payer && (
          <div className="mt-3">
            <PayPanel
              receiverName={payer.name}
              easypaisaNumber={payer.easypaisa_number}
              easypaisaName={payer.easypaisa_name}
              amount={share.share_amount}
            />
          </div>
        )}
    </div>
  );
}

function ExpenseCard({
  expense,
  detail,
  actingId,
  focused = false,
  go,
}: {
  expense: Expense;
  detail: GroupDetail;
  actingId: number | null;
  focused?: boolean;
  go: (r: Route) => void;
}) {
  const queryClient = useQueryClient();
  const [error, setError] = useState("");
  const [open, setOpen] = useState(focused);
  const articleRef = useRef<HTMLElement | null>(null);
  const receiptInputRef = useRef<HTMLInputElement | null>(null);
  const payer = detail.members.find((m) => m.id === expense.payer_member_id);
  const isPayerActing = actingId != null && actingId === expense.payer_member_id;

  useEffect(() => {
    if (focused) {
      setOpen(true);
      articleRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [focused]);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["group", detail.group.id] });
    void queryClient.invalidateQueries({ queryKey: ["groups"] });
  };

  const cancelFlow = useMutation({
    mutationFn: async (kind: string) => {
      if (kind === "request") return await api.requestCancel({ expenseId: expense.id });
      if (kind === "confirm") return await api.confirmCancel({ expenseId: expense.id });
      return await api.rejectCancel({ expenseId: expense.id });
    },
    onSuccess: () => {
      setError("");
      invalidate();
    },
    onError: (e) => setError(errText(e)),
  });

  const receipt = useMutation({
    mutationFn: async (file: File) => {
      const payload = await fileToImagePayload(file);
      return await api.setExpenseReceipt({
        expenseId: expense.id,
        dataBase64: payload.dataBase64,
        mimeType: payload.mimeType,
      });
    },
    onSuccess: () => {
      setError("");
      invalidate();
    },
    onError: (e) => setError(errText(e)),
  });
  const removeReceipt = useMutation({
    mutationFn: async () => await api.removeExpenseReceipt({ expenseId: expense.id }),
    onSuccess: () => {
      setError("");
      invalidate();
    },
    onError: (e) => setError(errText(e)),
  });

  const actingInvolved =
    actingId != null &&
    (actingId === expense.payer_member_id || expense.shares.some((s) => s.member_id === actingId));
  const adminMember = detail.members.find((m) => m.role === "admin");
  const adminName = adminMember?.name ?? "the admin";
  const viewerIsAdmin = actingId != null && adminMember?.id === actingId;
  const requesterName =
    detail.members.find((m) => m.id === expense.cancel_requested_by)?.name ?? "Someone";

  // Per-viewer colouring for the collapsed row: the card itself stays
  // neutral — only the viewer's own amount is coloured. Red while the
  // viewer's share on this expense is unpaid — including while it is still
  // waiting for their approval (before they accept it) — green while
  // accepted shares are still owed to the viewer (they paid), and neutral
  // once settled/paid, or when the share is declined.
  const viewerShare =
    actingId != null ? expense.shares.find((s) => s.member_id === actingId) : undefined;
  let collapsedTone: "owe" | "owed" | "neutral" = "neutral";
  let ownAmountLabel: string | null = null;
  if (actingId != null && expense.status !== "cancelled") {
    if (actingId === expense.payer_member_id) {
      const owedAmount = expense.shares
        .filter(
          (s) => !s.is_payer && s.accept_status === "accepted" && s.pay_status !== "paid",
        )
        .reduce((sum, s) => sum + s.share_amount, 0);
      if (owedAmount > 0) {
        collapsedTone = "owed";
        ownAmountLabel = `Owed to you ${rs(owedAmount)}`;
      }
    } else if (viewerShare && !viewerShare.is_payer) {
      if (viewerShare.accept_status !== "declined" && viewerShare.pay_status !== "paid") {
        collapsedTone = "owe";
      }
      ownAmountLabel = `Your share ${rs(viewerShare.share_amount)}`;
    }
  }
  const collapsedToneText =
    collapsedTone === "owe"
      ? "text-[var(--bad)]"
      : collapsedTone === "owed"
        ? "text-[var(--good)]"
        : "";

  return (
    <article
      ref={articleRef}
      className={`card-shadow rounded-3xl border bg-[var(--surface)] p-4 ${
        focused
          ? "border-[var(--accent)] ring-2 ring-[var(--accent)]"
          : "border-[var(--border)]"
      } ${expense.status === "cancelled" ? "opacity-60" : ""}`}
    >
      <button
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label={`${open ? "Hide" : "Show"} who is involved in ${expense.title}`}
        className="flex w-full items-center gap-3 text-left"
      >
        <span
          aria-hidden="true"
          className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
            expense.status === "cancelled"
              ? "bg-[var(--surface-alt)] text-[var(--dim)]"
              : "bg-[var(--accent-soft)] text-[var(--accent-strong)]"
          }`}
        >
          <Icon d={I.receipt} className="h-5 w-5" />
        </span>
        <span className="min-w-0 flex-1">
          <span
            className={`font-ledger block truncate text-lg font-bold leading-snug ${
              expense.status === "cancelled" ? "text-[var(--dim)] line-through" : ""
            }`}
          >
            {expense.title}
          </span>
          <span className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-[var(--dim)]">
            {prettyDate(expense.expense_date)}
            <span className="inline-block rounded-full bg-[var(--surface-alt)] px-2 py-0.5 text-[11px] font-semibold text-[var(--text)] ring-1 ring-[var(--border)]">
              {expense.category}
            </span>
            {expense.status === "cancelled" && (
              <span className="inline-block rounded-full bg-[var(--bad-soft)] px-2 py-0.5 text-[11px] font-semibold text-[var(--bad)]">Cancelled</span>
            )}
            {expense.status === "cancel_requested" && (
              <span className="inline-block rounded-full bg-[var(--warn-soft)] px-2 py-0.5 text-[11px] font-semibold text-[var(--warn)]">Cancel requested</span>
            )}
          </span>
        </span>
        <span className="shrink-0 text-right">
          <span
            className={`font-ledger block text-lg font-bold leading-none ${collapsedToneText}`}
          >
            {rs(expense.amount)}
          </span>
          {ownAmountLabel && (
            <span
              className={`mt-1 block text-xs font-semibold leading-none ${collapsedToneText || "text-[var(--dim)]"}`}
            >
              {ownAmountLabel}
            </span>
          )}
        </span>
        <Icon
          d={I.chevron}
          className={`h-5 w-5 shrink-0 text-[var(--dim)] transition-transform ${open ? "rotate-90" : ""}`}
        />
      </button>

      {open && (
      <div className="mt-4 border-t border-[var(--border)] pt-4">
      <p className="text-sm text-[var(--dim)]">
        Paid by{" "}
        <span className="font-semibold text-[var(--text)]">{expense.payer_name}</span> ·{" "}
        {prettyDate(expense.expense_date)} · {expense.category}
      </p>
      {expense.note && <p className="mt-0.5 text-sm text-[var(--dim)]">{expense.note}</p>}

      {(expense.receipt_url || (isPayerActing && expense.status !== "cancelled")) && (
        <div className="mt-3">
          {expense.receipt_url && (
            <img
              src={expense.receipt_url}
              alt={`Receipt photo for ${expense.title}`}
              className="max-h-72 w-full rounded-2xl bg-[var(--surface-alt)] object-contain ring-1 ring-[var(--border)]"
            />
          )}
          {isPayerActing && expense.status !== "cancelled" && (
            <div className="mt-2 flex flex-wrap gap-2">
              <button
                onClick={() => receiptInputRef.current?.click()}
                disabled={receipt.isPending}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2 text-sm font-medium disabled:opacity-60"
              >
                <Icon d={I.camera} className="h-4 w-4" />
                {receipt.isPending
                  ? "Attaching…"
                  : expense.receipt_url
                    ? "Change receipt photo"
                    : "Add receipt photo"}
              </button>
              {expense.receipt_url && (
                <button
                  onClick={() => removeReceipt.mutate()}
                  disabled={removeReceipt.isPending}
                  className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2 text-sm font-medium text-[var(--bad)] disabled:opacity-60"
                >
                  Remove
                </button>
              )}
            </div>
          )}
          <input
            ref={receiptInputRef}
            type="file"
            accept="image/*"
            aria-label={`Receipt photo for ${expense.title}`}
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) receipt.mutate(f);
              e.target.value = "";
            }}
          />
        </div>
      )}

      <div className="mt-3 space-y-2.5">
        {expense.shares.map((s) => (
          <ShareRow
            key={s.id}
            expense={expense}
            share={s}
            actingId={actingId}
            payer={payer}
            groupId={detail.group.id}
            adminName={adminName}
            viewerIsAdmin={viewerIsAdmin}
            onError={setError}
          />
        ))}
      </div>

      {expense.status === "cancel_requested" && (
        <div className="mt-4 rounded-2xl bg-[var(--warn-soft)] p-4 text-sm">
          <p>
            {requesterName} asked to cancel this expense. Another person involved has to
            agree before it is cancelled.
          </p>
          {actingInvolved && actingId !== expense.cancel_requested_by && (
            <div className="mt-2.5 flex flex-wrap gap-2">
              <button
                onClick={() => cancelFlow.mutate("confirm")}
                disabled={cancelFlow.isPending}
                className="rounded-xl bg-[var(--bad)] px-4 py-2 text-sm font-semibold text-white shadow-sm disabled:opacity-60"
              >
                Agree — cancel it
              </button>
              <button
                onClick={() => cancelFlow.mutate("reject")}
                disabled={cancelFlow.isPending}
                className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-sm disabled:opacity-60"
              >
                Keep the expense
              </button>
            </div>
          )}
          {actingId === expense.cancel_requested_by && (
            <p className="mt-1.5 text-xs text-[var(--dim)]">Waiting for another member involved to answer.</p>
          )}
        </div>
      )}

      {expense.status === "active" && isPayerActing && (
        <button
          onClick={() =>
            go({ name: "edit-expense", groupId: detail.group.id, expenseId: expense.id })
          }
          className="mt-4 mr-2 inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1.5 text-sm font-semibold"
        >
          <Icon d={I.pencil} className="h-3.5 w-3.5" /> Edit expense
        </button>
      )}
      {expense.status === "active" && actingInvolved && (
        <button
          onClick={() => cancelFlow.mutate("request")}
          disabled={cancelFlow.isPending}
          className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-[var(--bad-soft)] px-3.5 py-1.5 text-sm font-semibold text-[var(--bad)] disabled:opacity-60"
        >
          Ask to cancel this expense
        </button>
      )}
      {expense.status === "active" && !actingInvolved && actingId != null && (
        <p className="mt-4 text-xs text-[var(--dim)]">You are not part of this expense.</p>
      )}
      {error && <p className="mt-2 text-sm text-[var(--bad)]">{error}</p>}
      </div>
      )}
    </article>
  );
}

/* ------------------------------- Group tabs -------------------------------- */

function InviteCard({ detail }: { detail: GroupDetail }) {
  const [copied, setCopied] = useState(false);
  const code = detail.group.join_code;
  const meMember = detail.members.find((m) => m.id === detail.me_member_id);
  const isAdmin = meMember?.role === "admin";

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  return (
    <section
      aria-label="Invite people"
      className="card-shadow rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4"
    >
      <h3 className="flex items-center gap-2 font-ledger text-lg font-bold">
        <Icon d={I.key} className="h-5 w-5 text-[var(--accent)]" /> Invite people
      </h3>
      <p className="mt-1 text-sm text-[var(--dim)]">
        Share this code with anyone you want in the group. They enter it under
        “Join a group”, and send a request
        {isAdmin
          ? " — you approve it in the Members tab before they become a member."
          : " — the group admin approves it before they become a member."}{" "}
        Only members can see this group and its expenses.
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <span className="rounded-xl bg-[var(--surface-alt)] px-4 py-2.5 font-mono text-xl font-bold tracking-[0.3em]">
          {code}
        </span>
        <button
          onClick={copy}
          className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border)] px-4 py-2.5 text-sm font-semibold"
        >
          {copied ? <Icon d={I.check} className="h-4 w-4 text-[var(--good)]" /> : <Icon d={I.copy} className="h-4 w-4" />}
          {copied ? "Copied" : "Copy code"}
        </button>
      </div>
    </section>
  );
}

function OverviewTab({ detail, go }: { detail: GroupDetail; go: (r: Route) => void }) {
  const gid = detail.group.id;
  const meBalance = detail.balances.find((b) => b.member_id === detail.me_member_id);
  const pairs = nettedPairDebts(detail);
  const owedToMe = pairs.filter((p) => p.creditorId === detail.me_member_id);
  const iOwe = pairs.filter((p) => p.debtorId === detail.me_member_id);
  const owedToMeTotal = owedToMe.reduce((s, p) => s + p.amount, 0);
  const iOweTotal = iOwe.reduce((s, p) => s + p.amount, 0);
  const myNet = owedToMeTotal - iOweTotal;
  const cancelledTotal = [...owedToMe, ...iOwe].reduce(
    (s, p) => s + p.cancelledAmount,
    0,
  );
  const recent = detail.expenses.slice(0, 3);
  const myPending = detail.expenses.filter(
    (e) =>
      e.status !== "cancelled" &&
      e.shares.some(
        (s) => s.member_id === detail.me_member_id && !s.is_payer && s.accept_status === "pending",
      ),
  );

  return (
    <div className="space-y-4">
      {/* Stat cards */}
      <div className="grid grid-cols-2 gap-3">
        <div className="card-shadow rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
          <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-[var(--dim)]">
            <Icon d={I.wallet} className="h-4 w-4" /> Still open
          </p>
          <p className="font-ledger mt-1 text-2xl font-bold">
            {detail.group.open_amount > 0 ? rs(detail.group.open_amount) : "Settled"}
          </p>
          <p className="text-xs text-[var(--dim)]">accepted and not yet paid</p>
        </div>
        <div className="card-shadow rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
          <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-[var(--dim)]">
            <Icon d={I.clock} className="h-4 w-4" /> To approve
          </p>
          <p className="font-ledger mt-1 text-2xl font-bold">{detail.group.pending_approvals}</p>
          <p className="text-xs text-[var(--dim)]">shares waiting for an answer</p>
        </div>
      </div>

      <button
        onClick={() => go({ name: "summary", groupId: gid })}
        className="card-shadow flex w-full items-center gap-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4 text-left"
      >
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent-strong)]">
          <Icon d={I.calendar} className="h-5 w-5" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block font-semibold">Monthly summary</span>
          <span className="block text-xs text-[var(--dim)]">
            Totals, categories, who paid — copy or download
          </span>
        </span>
        <Icon d={I.chevron} className="h-4 w-4 shrink-0 text-[var(--dim)]" />
      </button>

      {/* Your position */}
      <section
        aria-label="Your position"
        className="card-shadow relative overflow-hidden rounded-3xl bg-[var(--band)] p-5 text-[var(--band-text)] ring-1 ring-white/10 sm:p-6"
      >
        <Icon
          d={I.scale}
          className="pointer-events-none absolute -right-5 -top-5 h-36 w-36 text-white/[0.06]"
        />
        <div className="relative">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/10 ring-1 ring-white/15">
              <Icon d={I.scale} className="h-5 w-5 text-[var(--band-dim)]" />
            </span>
            <p className="text-xs font-semibold uppercase tracking-widest text-[var(--band-dim)]">
              Your position in this group
            </p>
          </div>
          <div className="mt-4 flex items-center gap-3">
            <span
              aria-hidden="true"
              className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full ring-1 ${
                myNet > 0
                  ? "bg-emerald-400/20 text-emerald-300 ring-emerald-300/30"
                  : myNet < 0
                    ? "bg-red-400/20 text-red-300 ring-red-300/30"
                    : "bg-white/10 text-[var(--band-dim)] ring-white/15"
              }`}
            >
              <Icon
                d={myNet > 0 ? I.arrowDownLeft : myNet < 0 ? I.arrowUpRight : I.check}
                className="h-5 w-5"
              />
            </span>
            {myNet > 0 && (
              <p className="font-ledger text-4xl font-bold leading-tight">
                You are owed {rs(myNet)}
              </p>
            )}
            {myNet < 0 && (
              <p className="font-ledger text-4xl font-bold leading-tight">
                You owe {rs(-myNet)}
              </p>
            )}
            {myNet === 0 && (
              <p className="font-ledger text-4xl font-bold leading-tight">You're settled up</p>
            )}
          </div>
          <div className="mt-5 grid grid-cols-2 gap-3">
            <div className="rounded-2xl bg-red-400/10 p-3.5 ring-1 ring-red-300/20">
              <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-red-200/90">
                <Icon d={I.arrowUpRight} className="h-4 w-4 shrink-0" />
                You owe
              </p>
              <p className="font-ledger mt-1.5 text-2xl font-bold">{rs(iOweTotal)}</p>
            </div>
            <div className="rounded-2xl bg-emerald-400/10 p-3.5 ring-1 ring-emerald-300/20">
              <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-emerald-200/90">
                <Icon d={I.arrowDownLeft} className="h-4 w-4 shrink-0" />
                Owed to you
              </p>
              <p className="font-ledger mt-1.5 text-2xl font-bold">{rs(owedToMeTotal)}</p>
            </div>
          </div>
          {(cancelledTotal > 0 ||
            (meBalance?.pending_approval_count ?? 0) > 0 ||
            (meBalance?.payment_pending_amount ?? 0) > 0) && (
            <div className="mt-3.5 flex flex-wrap gap-1.5">
              {cancelledTotal > 0 && (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-2.5 py-1 text-xs font-medium ring-1 ring-white/10">
                  <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-sky-300" />
                  {rs(cancelledTotal)} cancelled out against each other
                </span>
              )}
              {(meBalance?.pending_approval_count ?? 0) > 0 && (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-2.5 py-1 text-xs font-medium ring-1 ring-white/10">
                  <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-300" />
                  {rs(meBalance?.pending_approval_amount ?? 0)} waiting for your approval
                </span>
              )}
              {(meBalance?.payment_pending_amount ?? 0) > 0 && (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-2.5 py-1 text-xs font-medium ring-1 ring-white/10">
                  <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-300" />
                  {rs(meBalance?.payment_pending_amount ?? 0)} payment on its way
                </span>
              )}
            </div>
          )}
          {(owedToMe.length > 0 || iOwe.length > 0) && (
            <div className="mt-5 space-y-5 border-t border-white/15 pt-5">
              {owedToMe.length > 0 && (
                <div>
                  <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-widest text-[var(--band-dim)]">
                    <Icon d={I.arrowDownLeft} className="h-4 w-4 text-emerald-300" />
                    Owes you
                  </p>
                  <ul className="mt-2.5 space-y-2">
                    {owedToMe.map((p) => (
                      <li
                        key={p.debtorId}
                        className="flex items-center gap-3 rounded-2xl bg-white/[0.07] px-3.5 py-3 ring-1 ring-white/10"
                      >
                        <span className="rounded-full ring-2 ring-emerald-300/40">
                          <Avatar name={p.debtorName} size="sm" />
                        </span>
                        <span className="min-w-0 flex-1 text-sm">
                          <span className="font-semibold">{p.debtorName}</span> owes you
                          <span className="mt-0.5 flex items-center gap-1 text-xs text-[var(--band-dim)]">
                            <Icon d={I.receipt} className="h-3.5 w-3.5 shrink-0" />
                            {p.expenseCount} {p.expenseCount === 1 ? "expense" : "expenses"}
                            {p.cancelledAmount > 0 &&
                              ` · ${rs(p.cancelledAmount)} cancelled out`}
                          </span>
                        </span>
                        <span className="font-ledger shrink-0 rounded-full bg-emerald-400/15 px-3 py-1.5 text-base font-bold text-emerald-200 ring-1 ring-emerald-300/25">
                          {rs(p.amount)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {iOwe.length > 0 && (
                <div>
                  <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-widest text-[var(--band-dim)]">
                    <Icon d={I.arrowUpRight} className="h-4 w-4 text-red-300" />
                    You owe
                  </p>
                  <ul className="mt-2.5 space-y-2">
                    {iOwe.map((p) => (
                      <li
                        key={p.creditorId}
                        className="flex items-center gap-3 rounded-2xl bg-white/[0.07] px-3.5 py-3 ring-1 ring-white/10"
                      >
                        <span className="rounded-full ring-2 ring-red-300/40">
                          <Avatar name={p.creditorName} size="sm" />
                        </span>
                        <span className="min-w-0 flex-1 text-sm">
                          You owe <span className="font-semibold">{p.creditorName}</span>
                          <span className="mt-0.5 flex items-center gap-1 text-xs text-[var(--band-dim)]">
                            <Icon d={I.receipt} className="h-3.5 w-3.5 shrink-0" />
                            {p.expenseCount} {p.expenseCount === 1 ? "expense" : "expenses"}
                            {p.cancelledAmount > 0 &&
                              ` · ${rs(p.cancelledAmount)} cancelled out`}
                          </span>
                        </span>
                        <span className="font-ledger shrink-0 rounded-full bg-red-400/15 px-3 py-1.5 text-base font-bold text-red-200 ring-1 ring-red-300/25">
                          {rs(p.amount)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
          {myPending.length > 0 && (
            <button
              onClick={() =>
                go({ name: "group", groupId: gid, tab: "expenses", expenseFilter: "mine" })
              }
              className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-white px-4 py-2 text-sm font-bold text-[var(--band)] shadow-sm"
            >
              Review {myPending.length} {myPending.length === 1 ? "expense" : "expenses"} waiting for you
              <Icon d={I.arrowRight} className="h-4 w-4" />
            </button>
          )}
        </div>
      </section>

      {/* Recent expenses */}
      <section aria-label="Recent expenses">
        <div className="mb-3 flex items-center justify-between gap-3 px-0.5">
          <h3 className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent-strong)]">
              <Icon d={I.receipt} className="h-5 w-5" />
            </span>
            <span className="font-ledger text-xl font-bold">Recent expenses</span>
          </h3>
          <button
            onClick={() => go({ name: "group", groupId: gid, tab: "expenses" })}
            className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--surface)] px-3 py-1.5 text-sm font-semibold text-[var(--accent)] ring-1 ring-[var(--border)]"
          >
            All expenses <Icon d={I.arrowRight} className="h-4 w-4" />
          </button>
        </div>
        {recent.length === 0 ? (
          <div className="card-shadow rounded-3xl border border-dashed border-[var(--border)] bg-[var(--surface)] p-6 text-center">
            <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent-strong)]">
              <Icon d={I.receipt} className="h-6 w-6" />
            </span>
            <p className="mt-3 text-sm text-[var(--dim)]">No expenses yet in this group.</p>
            <button
              onClick={() => go({ name: "add-expense", groupId: gid, fromTab: "overview" })}
              className="mt-3 rounded-xl bg-[var(--accent)] px-4 py-2.5 text-sm font-semibold text-white"
            >
              Add the first expense
            </button>
          </div>
        ) : (
          <ul className="space-y-2.5">
            {recent.map((exp) => (
              <li key={exp.id}>
                <button
                  onClick={() =>
                    go({ name: "group", groupId: gid, tab: "expenses", focusExpenseId: exp.id })
                  }
                  aria-label={`See the expense ${exp.title} in the Expenses tab`}
                  className="card-shadow flex w-full items-center gap-3.5 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3.5 text-left transition-transform active:scale-[0.99]"
                >
                  <span
                    aria-hidden="true"
                    className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${
                      exp.status === "cancelled"
                        ? "bg-[var(--surface-alt)] text-[var(--dim)]"
                        : "bg-[var(--accent-soft)] text-[var(--accent-strong)]"
                    }`}
                  >
                    <Icon d={I.receipt} className="h-5 w-5" />
                  </span>
                  <span
                    className={`font-ledger min-w-0 flex-1 truncate text-lg font-bold ${
                      exp.status === "cancelled" ? "text-[var(--dim)] line-through" : ""
                    }`}
                  >
                    {exp.title}
                  </span>
                  {exp.status === "cancelled" && (
                    <span className="shrink-0 rounded-full bg-[var(--bad-soft)] px-2.5 py-1 text-xs font-semibold text-[var(--bad)]">
                      Cancelled
                    </span>
                  )}
                  {exp.status === "cancel_requested" && (
                    <span className="shrink-0 rounded-full bg-[var(--warn-soft)] px-2.5 py-1 text-xs font-semibold text-[var(--warn)]">
                      Cancel requested
                    </span>
                  )}
                  <span
                    aria-hidden="true"
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--surface-alt)] text-[var(--dim)]"
                  >
                    <Icon d={I.chevron} className="h-4 w-4" />
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <InviteCard detail={detail} />
    </div>
  );
}

type ExpenseFilter = "all" | "mine" | "open" | "cancelled";

function ExpensesTab({
  detail,
  go,
  focusExpenseId,
  initialFilter,
}: {
  detail: GroupDetail;
  go: (r: Route) => void;
  focusExpenseId?: number;
  /** Applied when the tab is opened with a filter already chosen (e.g.
   * from Overview's "Review expenses waiting for you"). */
  initialFilter?: "mine";
}) {
  const gid = detail.group.id;
  const [filter, setFilter] = useState<ExpenseFilter>(initialFilter ?? "all");
  const [search, setSearch] = useState("");
  const meId = detail.me_member_id;

  // The tab stays mounted while switching tabs inside a group, so a filter
  // chosen on a later navigation has to be applied when the prop arrives,
  // not only on first mount.
  useEffect(() => {
    if (initialFilter) setFilter(initialFilter);
  }, [initialFilter]);

  // Same reason: when a specific expense is focused (tapped on Overview),
  // clear any filter/search that would hide it, so it is always there to
  // scroll into view.
  useEffect(() => {
    if (focusExpenseId != null) {
      setFilter("all");
      setSearch("");
    }
  }, [focusExpenseId]);

  const matches = (e: Expense): boolean => {
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      const hit =
        e.title.toLowerCase().includes(q) ||
        e.category.toLowerCase().includes(q) ||
        e.payer_name.toLowerCase().includes(q) ||
        e.shares.some((s) => s.member_name.toLowerCase().includes(q));
      if (!hit) return false;
    }
    if (filter === "all") return true;
    if (filter === "cancelled") return e.status === "cancelled";
    if (e.status === "cancelled") return false;
    if (filter === "mine") {
      return e.shares.some(
        (s) =>
          s.member_id === meId &&
          !s.is_payer &&
          (s.accept_status === "pending" ||
            (s.accept_status === "accepted" && s.pay_status !== "paid")),
      ) || e.payer_member_id === meId;
    }
    // open: has at least one accepted unpaid share or a pending share
    return e.shares.some(
      (s) => !s.is_payer && s.accept_status !== "declined" && s.pay_status !== "paid",
    );
  };
  const shown = detail.expenses.filter(matches);

  const chips: { key: ExpenseFilter; label: string }[] = [
    { key: "all", label: "All" },
    { key: "mine", label: "Needs my action" },
    { key: "open", label: "Still open" },
    { key: "cancelled", label: "Cancelled" },
  ];

  return (
    <div>
      <button
        onClick={() => go({ name: "add-expense", groupId: gid })}
        className="card-shadow flex w-full items-center justify-center gap-2 rounded-2xl bg-[var(--accent)] px-5 py-3.5 text-base font-bold text-white transition active:scale-[0.99]"
      >
        <Icon d={I.plus} className="h-5 w-5" /> Add expense
      </button>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {chips.map((c) => (
          <button
            key={c.key}
            onClick={() => setFilter(c.key)}
            className={`rounded-full border px-4 py-2 text-sm transition active:scale-[0.97] ${
              filter === c.key
                ? "border-transparent bg-[var(--accent)] font-semibold text-white shadow-md"
                : "border-[var(--border)] bg-[var(--surface)] font-medium text-[var(--dim)]"
            }`}
          >
            {c.label}
          </button>
        ))}
      </div>
      {detail.expenses.length > 1 && (
        <div className="relative mt-3">
          <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--dim)]">
            <Icon d={I.search} className="h-4 w-4" />
          </span>
          <label htmlFor="expense-search" className="sr-only">Search expenses</label>
          <input
            id="expense-search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search title, person, or category…"
            className="card-shadow w-full rounded-2xl border border-[var(--border)] bg-[var(--surface)] py-3 pl-10 pr-3.5 focus:border-[var(--accent)] focus:outline-none"
          />
        </div>
      )}
      <div className="mt-4 space-y-2.5">
        {shown.length === 0 && (
          <div className="card-shadow rounded-3xl border border-dashed border-[var(--border)] bg-[var(--surface)] p-6 text-center">
            <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent-strong)]">
              <Icon d={I.receipt} className="h-6 w-6" />
            </span>
            <p className="font-ledger mt-3 text-lg font-semibold">
              {detail.expenses.length === 0 ? "No expenses yet" : "Nothing matches this filter"}
            </p>
            <p className="mx-auto mt-1 max-w-xs text-sm text-[var(--dim)]">
              Every member of the group sees every expense here — who paid, each
              person's share, and whether it is approved, owed, or paid.
            </p>
          </div>
        )}
        {shown.map((exp) => (
          <ExpenseCard
            key={exp.id}
            expense={exp}
            detail={detail}
            actingId={meId}
            focused={exp.id === focusExpenseId}
            go={go}
          />
        ))}
      </div>
    </div>
  );
}

/**
 * A Balances section that starts collapsed to just its heading row; tapping
 * the heading expands or collapses the rows under it.
 */
function CollapsibleSection({
  label,
  warn = false,
  id,
  defaultOpen = false,
  children,
}: {
  label: string;
  warn?: boolean;
  /** Anchor id so a returning screen can scroll this section into view. */
  id?: string;
  /** Start expanded — used when returning from a person page opened here. */
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section
      id={id}
      aria-label={label}
      className={`card-shadow scroll-mt-28 rounded-[var(--radius)] border bg-[var(--surface)] p-4 ${
        warn ? "border-[var(--warn)]" : "border-[var(--border)]"
      }`}
    >
      <button
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-2 text-left"
      >
        <span className="font-ledger text-lg font-bold">{label}</span>
        <Icon
          d={I.chevron}
          className={`h-5 w-5 shrink-0 text-[var(--dim)] transition-transform ${open ? "rotate-90" : ""}`}
        />
      </button>
      {open && children}
    </section>
  );
}

function BalancesTab({
  detail,
  go,
  focusSection,
}: {
  detail: GroupDetail;
  go: (r: Route) => void;
  /** Set when returning from a person page: that section starts expanded
   * and is scrolled into view, so Back lands where the user left off. */
  focusSection?: BalanceSection;
}) {
  useEffect(() => {
    if (!focusSection) return;
    const raf = requestAnimationFrame(() => {
      document
        .getElementById(`balances-section-${focusSection}`)
        ?.scrollIntoView({ block: "start" });
    });
    return () => cancelAnimationFrame(raf);
  }, [focusSection]);

  const pairs = nettedPairDebts(detail);
  const pendingShares = detail.expenses.flatMap((e) =>
    e.status === "cancelled"
      ? []
      : e.shares
          .filter((s) => !s.is_payer && s.accept_status === "pending")
          .map((s) => ({ expense: e, share: s })),
  );

  return (
    <div className="space-y-4">
      <SettlePlanSection detail={detail} />
      <CollapsibleSection
        label="Who owes whom"
        id="balances-section-who-owes"
        defaultOpen={focusSection === "who-owes"}
      >
        {pairs.length === 0 ? (
          <p className="mt-3 rounded-xl bg-[var(--good-soft)] p-3 text-sm font-medium text-[var(--good)]">
            No open debts.
          </p>
        ) : (
          <div className="mt-3 space-y-2">
            {pairs.map((p) => {
              const targetId = p.debtorId === detail.me_member_id ? p.creditorId : p.debtorId;
              const targetName = p.debtorId === detail.me_member_id ? p.creditorName : p.debtorName;
              const debtorLabel = p.debtorId === detail.me_member_id ? "You" : p.debtorName;
              const creditorLabel = p.creditorId === detail.me_member_id ? "You" : p.creditorName;
              return (
                <button
                  key={`${p.debtorId}-${p.creditorId}`}
                  onClick={() =>
                    go({
                      name: "person",
                      groupId: detail.group.id,
                      memberId: targetId,
                      fromSection: "who-owes",
                    })
                  }
                  aria-label={`See combined balance with ${targetName}`}
                  className="flex w-full items-center gap-2 rounded-xl bg-[var(--surface-alt)] px-3 py-3 text-left"
                >
                  <Avatar name={targetName} size="sm" />
                  <p className="flex min-w-0 flex-1 items-center gap-1.5 text-sm font-semibold">
                    <span className="truncate">{debtorLabel}</span>
                    <Icon d={I.arrowRight} className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                    <span className="truncate">{creditorLabel}</span>
                  </p>
                  {p.cancelledAmount > 0 && (
                    <span className="shrink-0 rounded-full bg-[var(--accent-soft)] px-2.5 py-1 text-xs font-semibold text-[var(--accent)]">
                      Net
                    </span>
                  )}
                  <p className="font-ledger shrink-0 text-lg font-bold">{rs(p.amount)}</p>
                  <Icon d={I.chevron} className="h-4 w-4 shrink-0 text-[var(--dim)]" />
                </button>
              );
            })}
          </div>
        )}
      </CollapsibleSection>

      <CollapsibleSection
        label="Balance per person"
        id="balances-section-per-person"
        defaultOpen={focusSection === "per-person"}
      >
        <div className="mt-3 space-y-2">
          {detail.balances.map((b) => {
            // The row stays neutral — the small Owes / Owed / To approve /
            // Pending boxes inside it already carry the colours.
            return (
            <button
              key={b.member_id}
              onClick={() =>
                go({
                  name: "person",
                  groupId: detail.group.id,
                  memberId: b.member_id,
                  fromSection: "per-person",
                })
              }
              aria-label={`See combined balance with ${b.member_name}`}
              className="card-shadow flex w-full items-center gap-2.5 rounded-2xl border border-[var(--border)] bg-[var(--surface-alt)] px-3 py-3 text-left"
            >
              <span className="flex min-w-0 shrink-0 items-center gap-2">
                <span className="rounded-full ring-2 ring-[var(--border)]">
                  <Avatar name={b.member_name} size="sm" />
                </span>
                <span className="max-w-20 truncate text-sm font-bold">
                  {b.member_name}
                  {b.member_id === detail.me_member_id && (
                    <span className="ml-1 text-xs font-bold text-[var(--accent)]">(you)</span>
                  )}
                </span>
              </span>
              <span className="grid flex-1 grid-cols-4 gap-1.5">
                <span className="rounded-xl bg-[var(--bad-soft)] px-1.5 py-1.5 text-center ring-1 ring-[var(--bad)]/25">
                  <span className="block text-[10px] font-semibold tracking-wide text-[var(--bad)] uppercase">
                    Owes
                  </span>
                  <span className="font-ledger block truncate text-[13px] font-bold text-[var(--bad)]">
                    {rs(b.owes)}
                  </span>
                </span>
                <span className="rounded-xl bg-[var(--good-soft)] px-1.5 py-1.5 text-center ring-1 ring-[var(--good)]/25">
                  <span className="block text-[10px] font-semibold tracking-wide text-[var(--good)] uppercase">
                    Owed
                  </span>
                  <span className="font-ledger block truncate text-[13px] font-bold text-[var(--good)]">
                    {rs(b.owed_to_them)}
                  </span>
                </span>
                <span className="rounded-xl bg-yellow-100 px-1.5 py-1.5 text-center ring-1 ring-yellow-500/30 dark:bg-yellow-400/10 dark:ring-yellow-300/25">
                  <span className="block text-[10px] font-semibold tracking-wide text-yellow-700 uppercase dark:text-yellow-300">
                    To approve
                  </span>
                  <span className="font-ledger block truncate text-[13px] font-bold text-yellow-800 dark:text-yellow-200">
                    {rs(b.pending_approval_amount)}
                  </span>
                </span>
                <span className="rounded-xl bg-[var(--surface)] px-1.5 py-1.5 text-center ring-1 ring-[var(--border)]">
                  <span className="block text-[10px] font-semibold tracking-wide text-[var(--dim)] uppercase">
                    Pending
                  </span>
                  <span className="font-ledger block truncate text-[13px] font-bold">
                    {rs(b.payment_pending_amount)}
                  </span>
                </span>
              </span>
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--surface)] ring-1 ring-[var(--border)]">
                <Icon d={I.chevron} className="h-4 w-4 text-[var(--dim)]" />
              </span>
            </button>
            );
          })}
        </div>
      </CollapsibleSection>

      {pendingShares.length > 0 && (
        <CollapsibleSection label="Waiting for approval" warn>
          <div className="mt-2 divide-y divide-[var(--border)]">
            {pendingShares.map(({ expense, share }) => (
              <div key={share.id} className="flex items-center gap-2 py-2.5 text-sm">
                <p className="min-w-0 flex-1 leading-snug">
                  <span className="font-semibold">{expense.title}</span>
                  <span className="text-[var(--dim)]">
                    {" "}· {shortDate(expense.expense_date)} · {share.member_name} owes{" "}
                    {expense.payer_name}
                  </span>
                </p>
                <span className="shrink-0 rounded-full bg-[var(--warn-soft)] px-2.5 py-1 text-xs font-semibold text-[var(--warn)]">
                  To approve
                </span>
                <p className="font-ledger w-20 shrink-0 text-right font-bold">{rs(share.share_amount)}</p>
              </div>
            ))}
          </div>
        </CollapsibleSection>
      )}
    </div>
  );
}

/* --------------------------------- Members --------------------------------- */

function JoinRequestsCard({ detail }: { detail: GroupDetail }) {
  const queryClient = useQueryClient();
  const groupId = detail.group.id;
  const [error, setError] = useState("");

  const respond = useMutation({
    mutationFn: async (input: { requestId: number; approve: boolean }) =>
      await api.respondToJoinRequest(input),
    onSuccess: () => {
      setError("");
      void queryClient.invalidateQueries({ queryKey: ["group", groupId] });
      void queryClient.invalidateQueries({ queryKey: ["groups"] });
    },
    onError: (e) => setError(errText(e)),
  });

  if (detail.join_requests.length === 0) return null;

  return (
    <section
      aria-label="Join requests"
      className="card-shadow rounded-[var(--radius)] border-2 border-[var(--accent)] bg-[var(--surface)] p-4"
    >
      <h3 className="font-ledger text-lg font-bold">
        Join requests ({detail.join_requests.length})
      </h3>
      <p className="mt-1 text-sm text-[var(--dim)]">
        These people used the group's invite code. Approve someone to make them a
        member — only then can they see the group and its expenses.
      </p>
      <div className="mt-3 space-y-2">
        {detail.join_requests.map((r) => (
          <div
            key={r.id}
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border)] p-3"
          >
            <div className="flex items-center gap-2.5">
              <Avatar name={r.name} size="sm" />
              <div>
                <p className="font-medium">{r.name}</p>
                <p className="text-sm text-[var(--dim)]">
                  {r.profile_key ? `@${r.profile_key}` : "No profile"}
                  {r.phone ? ` · ${r.phone}` : ""}
                </p>
              </div>
            </div>
            <div className="flex gap-2">
              <button
                onClick={() => respond.mutate({ requestId: r.id, approve: true })}
                disabled={respond.isPending}
                className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
              >
                Approve
              </button>
              <button
                onClick={() => respond.mutate({ requestId: r.id, approve: false })}
                disabled={respond.isPending}
                className="rounded-lg border border-[var(--border)] px-4 py-2 text-sm text-[var(--bad)] disabled:opacity-60"
              >
                Reject
              </button>
            </div>
          </div>
        ))}
      </div>
      {error && <p className="mt-2 text-sm text-[var(--bad)]">{error}</p>}
    </section>
  );
}

function AdminDecisionsCard({ detail }: { detail: GroupDetail }) {
  const queryClient = useQueryClient();
  const groupId = detail.group.id;
  const [error, setError] = useState("");

  const decide = useMutation({
    mutationFn: async (input: { shareId: number; countsAsOwed: boolean }) =>
      await api.decideShareDispute(input),
    onSuccess: () => {
      setError("");
      void queryClient.invalidateQueries({ queryKey: ["group", groupId] });
      void queryClient.invalidateQueries({ queryKey: ["groups"] });
    },
    onError: (e) => setError(errText(e)),
  });

  const pending: { expense: Expense; share: Expense["shares"][number] }[] = [];
  for (const exp of detail.expenses) {
    if (exp.status === "cancelled") continue;
    for (const s of exp.shares) {
      if (!s.is_payer && s.dispute_status === "pending") {
        pending.push({ expense: exp, share: s });
      }
    }
  }

  if (pending.length === 0) return null;

  return (
    <section
      aria-label="Declined shares to decide"
      className="card-shadow rounded-[var(--radius)] border-2 border-[var(--warn)] bg-[var(--surface)] p-4"
    >
      <h3 className="font-ledger text-lg font-bold">
        Declined shares to decide ({pending.length})
      </h3>
      <p className="mt-1 text-sm text-[var(--dim)]">
        Someone declined their share of an expense, and the person who paid has
        asked you, the admin, to decide. If it counts, the share becomes a
        normal debt they owe; if you keep it declined, it never counts.
      </p>
      <div className="mt-3 space-y-2">
        {pending.map(({ expense, share }) => (
          <div
            key={share.id}
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border)] p-3"
          >
            <div className="flex items-center gap-2.5">
              <Avatar name={share.member_name} size="sm" />
              <div>
                <p className="font-medium">
                  {share.member_name} declined {rs(share.share_amount)}
                </p>
                <p className="text-sm text-[var(--dim)]">
                  {expense.title} · {rs(expense.amount)} paid by {expense.payer_name} ·{" "}
                  {prettyDate(expense.expense_date)}
                </p>
              </div>
            </div>
            <div className="flex gap-2">
              <button
                onClick={() => decide.mutate({ shareId: share.id, countsAsOwed: true })}
                disabled={decide.isPending}
                className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
              >
                It counts — they owe it
              </button>
              <button
                onClick={() => decide.mutate({ shareId: share.id, countsAsOwed: false })}
                disabled={decide.isPending}
                className="rounded-lg border border-[var(--border)] px-4 py-2 text-sm text-[var(--bad)] disabled:opacity-60"
              >
                Keep it declined
              </button>
            </div>
          </div>
        ))}
      </div>
      {error && <p className="mt-2 text-sm text-[var(--bad)]">{error}</p>}
    </section>
  );
}

function MembersTab({ detail, go }: { detail: GroupDetail; go: (r: Route) => void }) {
  const queryClient = useQueryClient();
  const groupId = detail.group.id;
  const meId = detail.me_member_id;
  const meMember = detail.members.find((m) => m.id === meId);
  const isAdmin = meMember?.role === "admin";
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editName, setEditName] = useState("");
  const [editPhone, setEditPhone] = useState("");
  const [editEpName, setEditEpName] = useState("");
  const [editEpNumber, setEditEpNumber] = useState("");
  const [rowError, setRowError] = useState("");
  const [showDelete, setShowDelete] = useState(false);
  const [deleteError, setDeleteError] = useState("");

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["group", groupId] });
    void queryClient.invalidateQueries({ queryKey: ["groups"] });
  };

  const update = useMutation({
    mutationFn: async (memberId: number) =>
      await api.updateMember({
        memberId,
        name: editName.trim(),
        phone: editPhone.trim(),
        easypaisaName: editEpName.trim(),
        easypaisaNumber: editEpNumber.trim(),
      }),
    onSuccess: () => {
      setEditingId(null);
      setRowError("");
      invalidate();
    },
    onError: (e) => setRowError(errText(e)),
  });

  const remove = useMutation({
    mutationFn: async (memberId: number) => await api.removeMember({ memberId }),
    onSuccess: () => {
      setRowError("");
      invalidate();
    },
    onError: (e) => setRowError(errText(e)),
  });

  const del = useMutation({
    mutationFn: async () => await api.deleteGroup({ groupId }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["groups"] });
      go({ name: "home" });
    },
    onError: (e) => setDeleteError(errText(e)),
  });

  const startEdit = (m: Member) => {
    setEditingId(m.id);
    setEditName(m.name);
    setEditPhone(m.phone);
    setEditEpName(m.easypaisa_name);
    setEditEpNumber(m.easypaisa_number);
    setRowError("");
  };

  return (
    <div className="space-y-4">
      {isAdmin && <JoinRequestsCard detail={detail} />}
      {isAdmin && <AdminDecisionsCard detail={detail} />}
      <InviteCard detail={detail} />

      <section aria-label="Members">
        <div className="mb-2 flex items-center justify-between gap-3">
          <h3 className="font-ledger text-lg font-bold">
            Members ({detail.members.length})
          </h3>
          {isAdmin && (
            <button
              onClick={() => go({ name: "add-member", groupId })}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent)] px-3.5 py-2 text-sm font-semibold text-white"
            >
              <Icon d={I.plus} className="h-4 w-4" /> Add member
            </button>
          )}
        </div>
        {!isAdmin && (
          <p className="mb-2 text-sm text-[var(--dim)]">
            Only the group admin can add members or approve join requests.
          </p>
        )}
        <div className="space-y-2">
          {detail.members.map((m) => (
            <div
              key={m.id}
              className="card-shadow rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3.5"
            >
              {editingId === m.id ? (
                <div>
                  <label htmlFor={`edit-name-${m.id}`} className="block text-sm font-medium">Name</label>
                  <input
                    id={`edit-name-${m.id}`}
                    {...FIELDS.updateMember.name}
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2"
                  />
                  <div className="mt-2">
                    <label htmlFor={`edit-phone-${m.id}`} className="block text-sm font-medium">Phone</label>
                    <input
                      id={`edit-phone-${m.id}`}
                      {...FIELDS.updateMember.phone}
                      value={editPhone}
                      onChange={(e) => setEditPhone(e.target.value)}
                      inputMode="tel"
                      className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2"
                    />
                  </div>
                  {m.profile_key && (
                    <p className="mt-2 text-sm text-[var(--dim)]">
                      Linked profile: <span className="font-medium text-[var(--text)]">@{m.profile_key}</span>
                    </p>
                  )}
                  <label htmlFor={`edit-epname-${m.id}`} className="mt-2 block text-sm font-medium">Easypaisa account name</label>
                  <input
                    id={`edit-epname-${m.id}`}
                    {...FIELDS.updateMember.easypaisaName}
                    value={editEpName}
                    onChange={(e) => setEditEpName(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2"
                  />
                  <label htmlFor={`edit-epnum-${m.id}`} className="mt-2 block text-sm font-medium">Easypaisa number</label>
                  <input
                    id={`edit-epnum-${m.id}`}
                    {...FIELDS.updateMember.easypaisaNumber}
                    value={editEpNumber}
                    onChange={(e) => setEditEpNumber(e.target.value)}
                    inputMode="tel"
                    className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2"
                  />
                  <div className="mt-3 flex gap-2">
                    <button
                      onClick={() => {
                        if (!editName.trim()) {
                          setRowError("The name can't be empty.");
                          return;
                        }
                        update.mutate(m.id);
                      }}
                      disabled={update.isPending}
                      className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
                    >
                      Save
                    </button>
                    <button
                      onClick={() => setEditingId(null)}
                      className="rounded-lg border border-[var(--border)] px-4 py-2 text-sm"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex items-start gap-3">
                  <Avatar name={m.name} />
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold">
                      {m.name}
                      {m.role === "admin" && (
                        <span className="ml-2 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-xs font-semibold text-[var(--accent)]">Admin</span>
                      )}
                      {m.id === meId && (
                        <span className="ml-2 rounded-full bg-[var(--surface-alt)] px-2 py-0.5 text-xs font-semibold">You</span>
                      )}
                      {!m.profile_key && (
                        <span className="ml-2 rounded-full bg-[var(--warn-soft)] px-2 py-0.5 text-xs font-semibold text-[var(--warn)]">No profile linked</span>
                      )}
                    </p>
                    {m.profile_key && (
                      <p className="truncate text-sm text-[var(--dim)]">Profile @{m.profile_key}</p>
                    )}
                    {m.email && <p className="truncate text-sm text-[var(--dim)]">{m.email}</p>}
                    {m.phone && <p className="text-sm text-[var(--dim)]">{m.phone}</p>}
                    {!m.profile_key && !m.phone && (
                      <p className="text-sm text-[var(--dim)]">
                        Not linked to a test profile yet — they can claim this spot
                        with the group's invite code, or the admin can add them again
                        linked to their profile.
                      </p>
                    )}
                    {m.easypaisa_number ? (
                      <p className="text-sm text-[var(--dim)]">
                        Easypaisa: {m.easypaisa_number}
                        {m.easypaisa_name ? ` · ${m.easypaisa_name}` : ""}
                      </p>
                    ) : (
                      <p className="text-sm text-[var(--dim)]">No Easypaisa details yet</p>
                    )}
                  </div>
                  {(isAdmin || m.id === meId) && (
                    <div className="flex shrink-0 flex-col gap-2 sm:flex-row">
                      <button
                        onClick={() => startEdit(m)}
                        aria-label={`Edit ${m.name}`}
                        className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm"
                      >
                        Edit
                      </button>
                      {isAdmin && m.role !== "admin" && (
                        <button
                          onClick={() => remove.mutate(m.id)}
                          aria-label={`Remove ${m.name}`}
                          className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--bad)]"
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
        {rowError && <p className="mt-2 text-sm text-[var(--bad)]">{rowError}</p>}
      </section>

      {isAdmin && (
        <div className="border-t border-[var(--border)] pt-4">
          {!showDelete ? (
            <button onClick={() => setShowDelete(true)} className="text-sm font-medium text-[var(--bad)]">
              Delete this group
            </button>
          ) : (
            <div className="card-shadow rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
              <p className="text-sm">
                Delete “{detail.group.name}” with all its members and expenses? This can't be undone.
              </p>
              {deleteError && <p className="mt-2 text-sm text-[var(--bad)]">{deleteError}</p>}
              <div className="mt-3 flex gap-2">
                <button
                  onClick={() => del.mutate()}
                  disabled={del.isPending}
                  className="rounded-lg bg-[var(--bad)] px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
                >
                  {del.isPending ? "Deleting…" : "Yes, delete"}
                </button>
                <button
                  onClick={() => setShowDelete(false)}
                  className="rounded-lg border border-[var(--border)] px-4 py-2 text-sm"
                >
                  Keep it
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/* ----------------------------- Add member screen ---------------------------- */

function AddMemberScreen({ groupId, go }: { groupId: number; go: (r: Route) => void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [profileKey, setProfileKey] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [epName, setEpName] = useState("");
  const [epNumber, setEpNumber] = useState("");
  const [formError, setFormError] = useState("");

  const profiles = useQuery({
    queryKey: ["profiles"],
    queryFn: () => api.listProfiles({}),
  });
  const profileList = profiles.data?.profiles ?? [];

  const add = useMutation({
    mutationFn: async () =>
      await api.addMember({
        groupId,
        name: name.trim(),
        profileKey,
        email: email.trim(),
        phone: phone.trim(),
        easypaisaName: epName.trim(),
        easypaisaNumber: epNumber.trim(),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["group", groupId] });
      void queryClient.invalidateQueries({ queryKey: ["groups"] });
      go({ name: "group", groupId, tab: "members" });
    },
    onError: (e) => setFormError(errText(e)),
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setFormError("Type the member's name first.");
      return;
    }
    if (!profileKey && !phone.trim() && !email.trim()) {
      setFormError("Link their profile, add their email, or add a phone number so they can claim this spot with the invite code.");
      return;
    }
    add.mutate();
  };

  return (
    <div className="px-4 pt-4">
      <ScreenHeader
        title="Add a member"
        subtitle="Link them to their profile and the group appears for that profile straight away — nobody else can see it or act for them. Adding their Google email works too: the group opens for them when they sign in with that Google account. Without a link, they can claim this spot later with the group's invite code."
        onBack={() => go({ name: "group", groupId, tab: "members" })}
        backLabel="Members"
      />
      <form
        onSubmit={submit}
        className="card-shadow rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-5"
      >
        <label htmlFor="member-name" className="block text-sm font-medium">Name</label>
        <input
          id="member-name"
          {...FIELDS.addMember.name}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g. Ahmed"
          className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5"
        />
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="member-profile" className="block text-sm font-medium">Profile</label>
            <select
              id="member-profile"
              value={profileKey}
              onChange={(e) => setProfileKey(e.target.value)}
              className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5"
            >
              <option value="">Not linked yet</option>
              {profileList.map((p) => (
                <option key={p.id} value={p.key}>
                  {p.google_linked ? `${p.name} · ${p.email}` : `${p.name} (@${p.key})`}
                </option>
              ))}
            </select>
            {profiles.data && profileList.length === 0 && (
              <p className="mt-1 text-xs text-[var(--dim)]">
                No profiles exist yet — create test profiles from the sign-in
                screen (Switch on the home screen), or add their email instead.
              </p>
            )}
          </div>
          <div>
            <label htmlFor="member-phone" className="block text-sm font-medium">Phone number</label>
            <input
              id="member-phone"
              {...FIELDS.addMember.phone}
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              inputMode="tel"
              placeholder="03xx xxxxxxx"
              className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5"
            />
          </div>
        </div>
        <div className="mt-3">
          <label htmlFor="member-email" className="block text-sm font-medium">
            Email <span className="font-normal text-[var(--dim)]">(optional — their Google email links this member to their Google sign-in)</span>
          </label>
          <input
            id="member-email"
            {...FIELDS.addMember.email}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            inputMode="email"
            placeholder="name@gmail.com"
            className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5"
          />
        </div>
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="member-ep-name" className="block text-sm font-medium">
              Easypaisa account name <span className="font-normal text-[var(--dim)]">(optional)</span>
            </label>
            <input
              id="member-ep-name"
              {...FIELDS.addMember.easypaisaName}
              value={epName}
              onChange={(e) => setEpName(e.target.value)}
              className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5"
            />
          </div>
          <div>
            <label htmlFor="member-ep-number" className="block text-sm font-medium">
              Easypaisa number <span className="font-normal text-[var(--dim)]">(optional)</span>
            </label>
            <input
              id="member-ep-number"
              {...FIELDS.addMember.easypaisaNumber}
              value={epNumber}
              onChange={(e) => setEpNumber(e.target.value)}
              inputMode="tel"
              placeholder="03xx xxxxxxx"
              className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5"
            />
          </div>
        </div>
        {formError && <p className="mt-3 text-sm text-[var(--bad)]">{formError}</p>}
        <button
          type="submit"
          disabled={add.isPending}
          className="mt-5 w-full rounded-xl bg-[var(--accent)] px-4 py-3 font-semibold text-white disabled:opacity-60"
        >
          {add.isPending ? "Adding…" : "Add member"}
        </button>
      </form>
    </div>
  );
}

/* ---------------------------- Add expense screen ---------------------------- */

/* --------------------- Split editor & categories --------------------- */

type SplitMode = "equal" | "exact" | "percent";
type SplitState = {
  mode: SplitMode;
  memberIds: number[];
  /** Per-member typed values for exact (rupees) and percent modes. */
  values: Record<number, string>;
};

/** Client mirror of the server's split maths, for live per-person amounts. */
function splitAmounts(amount: number, payerId: number, state: SplitState): Map<number, number> {
  const map = new Map<number, number>();
  const ids = [payerId, ...state.memberIds.filter((id) => id !== payerId)];
  if (amount < 1 || ids.length === 0) return map;
  if (state.mode === "equal") {
    const base = Math.floor(amount / ids.length);
    const rem = amount - base * ids.length;
    ids.forEach((id, i) => map.set(id, base + (i < rem ? 1 : 0)));
    return map;
  }
  if (state.mode === "exact") {
    for (const id of ids) {
      const v = Math.floor(Number(state.values[id] ?? 0));
      map.set(id, Number.isFinite(v) && v > 0 ? v : 0);
    }
    return map;
  }
  const parts = ids.map((id) => {
    const raw = Math.floor(Number(state.values[id] ?? 0));
    const pct = Number.isFinite(raw) && raw > 0 ? raw : 0;
    const exact = (amount * pct) / 100;
    return { id, amt: Math.floor(exact), frac: exact - Math.floor(exact) };
  });
  let left = amount - parts.reduce((s, p) => s + p.amt, 0);
  for (const p of [...parts].sort((a, b) => b.frac - a.frac)) {
    if (left <= 0) break;
    p.amt += 1;
    left -= 1;
  }
  for (const p of parts) map.set(p.id, p.amt);
  return map;
}

/** Why the current split can't be saved yet, or null when it can. */
function splitProblem(amount: number, payerId: number, state: SplitState): string | null {
  if (state.memberIds.filter((id) => id !== payerId).length < 1) {
    return "Pick at least one other member to split with.";
  }
  if (state.mode === "exact") {
    const amounts = splitAmounts(amount, payerId, state);
    if (![...amounts.entries()].some(([id, a]) => id !== payerId && a > 0)) {
      return "Give at least one other member an amount above zero.";
    }
    const sum = [...amounts.values()].reduce((a, b) => a + b, 0);
    if (sum !== amount) {
      return `The amounts add up to ${rs(sum)} — they must add up to ${rs(amount)}.`;
    }
  }
  if (state.mode === "percent") {
    const ids = [payerId, ...state.memberIds.filter((id) => id !== payerId)];
    const sum = ids.reduce((s, id) => {
      const v = Math.floor(Number(state.values[id] ?? 0));
      return s + (Number.isFinite(v) && v > 0 ? v : 0);
    }, 0);
    if (sum !== 100) {
      return `The percentages add up to ${sum}% — they must add up to 100%.`;
    }
  }
  return null;
}

function buildSplitValues(
  payerId: number,
  state: SplitState,
): { memberId: number; value: number }[] {
  if (state.mode === "equal") return [];
  const ids = [payerId, ...state.memberIds.filter((id) => id !== payerId)];
  return ids.map((id) => {
    const v = Math.floor(Number(state.values[id] ?? 0));
    return { memberId: id, value: Number.isFinite(v) && v > 0 ? v : 0 };
  });
}

function SplitEditor({
  members,
  payerId,
  amount,
  state,
  onChange,
}: {
  members: Member[];
  payerId: number;
  amount: number;
  state: SplitState;
  onChange: (s: SplitState) => void;
}) {
  const amounts = splitAmounts(amount, payerId, state);
  const selected = members.filter((m) => state.memberIds.includes(m.id));
  const exactSum = [...amounts.values()].reduce((a, b) => a + b, 0);
  const pctSum = [payerId, ...state.memberIds.filter((id) => id !== payerId)].reduce(
    (s, id) => {
      const v = Math.floor(Number(state.values[id] ?? 0));
      return s + (Number.isFinite(v) && v > 0 ? v : 0);
    },
    0,
  );

  const toggle = (id: number) => {
    onChange({
      ...state,
      memberIds: state.memberIds.includes(id)
        ? state.memberIds.filter((x) => x !== id)
        : [...state.memberIds, id],
    });
  };
  const setValue = (id: number, v: string) => {
    onChange({ ...state, values: { ...state.values, [id]: v.replace(/[^0-9]/g, "") } });
  };

  return (
    <fieldset className="mt-5">
      <legend className="text-sm font-semibold">
        <Icon d={I.scale} className="mr-1.5 inline h-4 w-4 text-[var(--accent)]" />
        Split between
      </legend>
      <div className="mt-2.5 flex flex-wrap gap-2">
        {members.map((m) => {
          const on = state.memberIds.includes(m.id);
          return (
            <label
              key={m.id}
              className={`flex cursor-pointer items-center gap-2 rounded-full border py-1.5 pl-1.5 pr-3.5 text-sm transition active:scale-[0.97] ${
                on
                  ? "border-transparent bg-[var(--accent)] font-semibold text-white shadow-md"
                  : "border-[var(--border)] bg-[var(--surface)]"
              }`}
            >
              <Avatar name={m.name} size="sm" />
              <input
                type="checkbox"
                checked={on}
                onChange={() => toggle(m.id)}
                aria-label={`Split with ${m.name}`}
              />
              {m.name}
              {m.id === payerId ? " (paid)" : ""}
            </label>
          );
        })}
      </div>

      <div
        role="group"
        aria-label="How to split"
        className="mt-3 grid grid-cols-3 gap-1 rounded-xl bg-[var(--surface-alt)] p-1"
      >
        {(
          [
            { key: "equal", label: "Equal" },
            { key: "exact", label: "Exact amounts" },
            { key: "percent", label: "Percentages" },
          ] as const
        ).map((opt) => (
          <button
            key={opt.key}
            type="button"
            aria-pressed={state.mode === opt.key}
            onClick={() => onChange({ ...state, mode: opt.key })}
            className={`rounded-lg px-2 py-2 text-sm transition ${
              state.mode === opt.key
                ? "bg-[var(--surface)] font-semibold shadow-sm"
                : "font-medium text-[var(--dim)]"
            }`}
          >
            {opt.label}
          </button>
        ))}
      </div>

      {state.mode !== "equal" && selected.length > 0 && (
        <div className="mt-3 space-y-2">
          {selected.map((m) => (
            <div key={m.id} className="flex items-center gap-2.5">
              <Avatar name={m.name} size="sm" />
              <span className="min-w-0 flex-1 truncate text-sm font-medium">
                {m.name}
                {m.id === payerId ? " (paid)" : ""}
              </span>
              {state.mode === "percent" && (
                <span className="font-ledger shrink-0 text-sm font-bold text-[var(--dim)]">
                  {rs(amounts.get(m.id) ?? 0)}
                </span>
              )}
              <span className="flex shrink-0 items-center gap-1">
                {state.mode === "exact" && (
                  <span className="text-sm font-semibold text-[var(--dim)]">Rs.</span>
                )}
                <input
                  value={state.values[m.id] ?? ""}
                  onChange={(e) => setValue(m.id, e.target.value)}
                  inputMode="numeric"
                  aria-label={
                    state.mode === "exact" ? `${m.name} amount in rupees` : `${m.name} percentage`
                  }
                  placeholder="0"
                  className="w-20 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-2.5 py-2 text-right focus:border-[var(--accent)] focus:outline-none"
                />
                {state.mode === "percent" && (
                  <span className="text-sm font-semibold text-[var(--dim)]">%</span>
                )}
              </span>
            </div>
          ))}
        </div>
      )}

      {state.mode === "equal" && amount > 0 && state.memberIds.length > 0 && (
        <p className="mt-3 flex items-start gap-2 rounded-2xl bg-[var(--accent-soft)] px-3.5 py-2.5 text-sm font-medium text-[var(--accent-strong)]">
          <Icon d={I.scale} className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            About {rs(Math.floor(amount / state.memberIds.length))} each — each person's
            share becomes a debt only after they accept it.
          </span>
        </p>
      )}
      {state.mode === "exact" && amount > 0 && (
        <p
          className={`mt-3 rounded-2xl px-3.5 py-2.5 text-sm font-medium ${
            exactSum === amount
              ? "bg-[var(--good-soft)] text-[var(--good)]"
              : "bg-[var(--warn-soft)] text-[var(--warn)]"
          }`}
        >
          Adds up to {rs(exactSum)} of {rs(amount)}
          {exactSum === amount ? " — exact." : "."}
        </p>
      )}
      {state.mode === "percent" && amount > 0 && (
        <p
          className={`mt-3 rounded-2xl px-3.5 py-2.5 text-sm font-medium ${
            pctSum === 100
              ? "bg-[var(--good-soft)] text-[var(--good)]"
              : "bg-[var(--warn-soft)] text-[var(--warn)]"
          }`}
        >
          Adds up to {pctSum}% of 100%{pctSum === 100 ? " — the Rs. amounts are shown per person above." : "."}
        </p>
      )}
    </fieldset>
  );
}

const BUILTIN_CATEGORIES = ["Food", "Petrol", "Hotel", "Tickets", "Other"];

function CategoryPicker({
  detail,
  value,
  onChange,
}: {
  detail: GroupDetail;
  value: string;
  onChange: (c: string) => void;
}) {
  const queryClient = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const [error, setError] = useState("");
  const add = useMutation({
    mutationFn: async () => await api.addCategory({ groupId: detail.group.id, name: newName.trim() }),
    onSuccess: (res) => {
      setError("");
      setAdding(false);
      setNewName("");
      onChange(res.category);
      void queryClient.invalidateQueries({ queryKey: ["group", detail.group.id] });
    },
    onError: (e) => setError(errText(e)),
  });
  const all = [...BUILTIN_CATEGORIES, ...detail.custom_categories];
  return (
    <div className="mt-5">
      <p className="text-sm font-semibold">
        <Icon d={I.receipt} className="mr-1.5 inline h-4 w-4 text-[var(--accent)]" />
        Category
      </p>
      <div className="mt-2.5 flex flex-wrap gap-2">
        {all.map((c) => (
          <button
            key={c}
            type="button"
            aria-pressed={value === c}
            onClick={() => onChange(c)}
            className={`rounded-full border px-4 py-2 text-sm transition active:scale-[0.97] ${
              value === c
                ? "border-transparent bg-[var(--accent)] font-semibold text-white shadow-md"
                : "border-[var(--border)] bg-[var(--surface)] font-medium"
            }`}
          >
            {c}
          </button>
        ))}
        {!adding && (
          <button
            type="button"
            onClick={() => setAdding(true)}
            className="rounded-full border border-dashed border-[var(--border)] px-4 py-2 text-sm font-medium text-[var(--accent)]"
          >
            + Custom
          </button>
        )}
      </div>
      {adding && (
        <div className="mt-2.5">
          <div className="flex gap-2">
            <label htmlFor="custom-category" className="sr-only">Custom category name</label>
            <input
              id="custom-category"
              {...FIELDS.addCategory.name}
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="e.g. Gifts, Transport"
              className="min-w-0 flex-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 focus:border-[var(--accent)] focus:outline-none"
            />
            <button
              type="button"
              disabled={add.isPending || !newName.trim()}
              onClick={() => add.mutate()}
              className="shrink-0 rounded-xl bg-[var(--accent)] px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-60"
            >
              {add.isPending ? "Adding…" : "Add"}
            </button>
            <button
              type="button"
              onClick={() => {
                setAdding(false);
                setError("");
              }}
              className="shrink-0 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-sm"
            >
              Cancel
            </button>
          </div>
          {error && <p className="mt-2 text-sm text-[var(--bad)]">{error}</p>}
        </div>
      )}
    </div>
  );
}

/** Reads a picked photo into the payload the receipt action stores. JPEG,
 * PNG and WebP go as they are; anything else (e.g. HEIC) is converted to
 * JPEG through a canvas first. */
async function fileToImagePayload(
  file: File,
): Promise<{ dataBase64: string; mimeType: string }> {
  const { dataBase64, mimeType } = await fileToBase64(file);
  if (mimeType === "image/jpeg" || mimeType === "image/png" || mimeType === "image/webp") {
    return { dataBase64, mimeType };
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("That photo couldn't be read."));
      el.src = url;
    });
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const cx = canvas.getContext("2d");
    if (!cx) throw new Error("That photo couldn't be read.");
    cx.drawImage(img, 0, 0);
    const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
    return { dataBase64: dataUrl.split(",")[1] ?? "", mimeType: "image/jpeg" };
  } finally {
    URL.revokeObjectURL(url);
  }
}

function AddExpenseScreen({
  groupId,
  fromTab = "expenses",
  go,
}: {
  groupId: number;
  /** The group tab the form was opened from; Back returns to that tab. */
  fromTab?: "overview" | "expenses";
  go: (r: Route) => void;
}) {
  const queryClient = useQueryClient();
  const detail = useQuery({ queryKey: ["group", groupId], queryFn: () => api.getGroup({ groupId }) });
  const [title, setTitle] = useState("");
  const [amount, setAmount] = useState("");
  const [category, setCategory] = useState("Other");
  const [split, setSplit] = useState<SplitState>({ mode: "equal", memberIds: [], values: {} });
  const [date, setDate] = useState(todayStr());
  const [note, setNote] = useState("");
  const [formError, setFormError] = useState("");
  const seenMemberIds = useRef<Set<number>>(new Set());
  const d = detail.data;
  // The person adding the expense is always the one who paid: the payer is
  // the active profile's own member, never picked in the form. The server
  // derives the same member from the active profile when saving.
  const payerId = d?.me_member_id ?? null;

  useEffect(() => {
    if (!d) return;
    const ids = d.members.map((m) => m.id);
    const newIds = ids.filter((id) => !seenMemberIds.current.has(id));
    if (newIds.length === 0) return;
    seenMemberIds.current = new Set(ids);
    setSplit((prev) => ({
      ...prev,
      memberIds: [...new Set([...prev.memberIds.filter((id) => ids.includes(id)), ...newIds])],
    }));
  }, [d]);

  const create = useMutation({
    mutationFn: async () =>
      await api.createExpense({
        groupId,
        title: title.trim(),
        amount: Number(amount),
        category,
        memberIds: split.memberIds,
        splitMode: split.mode,
        splitValues: payerId != null ? buildSplitValues(payerId, split) : [],
        expenseDate: date,
        note: note.trim(),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["group", groupId] });
      void queryClient.invalidateQueries({ queryKey: ["groups"] });
      go({ name: "group", groupId, tab: "expenses" });
    },
    onError: (e) => setFormError(errText(e)),
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setFormError("What was this expense for?");
      return;
    }
    const amt = Number(amount);
    if (!Number.isFinite(amt) || amt < 1 || !Number.isInteger(amt)) {
      setFormError("Enter the amount in whole rupees.");
      return;
    }
    if (payerId == null) {
      setFormError("You need to be a member of this group to add an expense.");
      return;
    }
    const problem = splitProblem(amt, payerId, split);
    if (problem) {
      setFormError(problem);
      return;
    }
    if (!date) {
      setFormError("Pick the date of the expense.");
      return;
    }
    create.mutate();
  };

  const back = () => go({ name: "group", groupId, tab: fromTab });
  const backLabel = fromTab === "overview" ? "Overview" : "Expenses";

  if (detail.isPending) {
    return (
      <div className="px-4 pt-4">
        <ScreenHeader title="Add an expense" onBack={back} backLabel={backLabel} />
        <p className="text-sm text-[var(--dim)]">Loading group…</p>
      </div>
    );
  }
  if (detail.error || !d) {
    return (
      <div className="px-4 pt-4">
        <ScreenHeader title="Add an expense" onBack={() => go({ name: "home" })} backLabel="Your groups" />
        <p className="text-sm text-[var(--bad)]">
          {detail.error ? errText(detail.error) : "Group not found."}
        </p>
      </div>
    );
  }
  if (d.members.length < 2) {
    return (
      <div className="px-4 pt-4">
        <ScreenHeader title="Add an expense" onBack={back} backLabel={backLabel} />
        <div className="card-shadow rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-5 text-sm text-[var(--dim)]">
          Add at least one more member first — an expense needs one who paid and at
          least one person to split with.
          <button
            onClick={() => go({ name: "group", groupId, tab: "members" })}
            className="mt-3 block rounded-xl bg-[var(--accent)] px-4 py-2.5 font-semibold text-white"
          >
            Go to Members
          </button>
        </div>
      </div>
    );
  }

  const perPerson =
    split.mode === "equal" && split.memberIds.length > 0 && Number(amount) > 0
      ? Math.floor(Number(amount) / split.memberIds.length)
      : null;
  const today = todayStr();
  const yesterday = dateStrOffset(-1);

  return (
    <div className="px-4 pt-4">
      <ScreenHeader
        title="Add an expense"
        subtitle={`In “${d.group.name}”. Everyone in the group will see it. Each person's share becomes a debt only after they accept it.`}
        onBack={back}
        backLabel={backLabel}
      />
      <form
        onSubmit={submit}
        className="card-shadow rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6"
      >
        <label htmlFor="exp-title" className="block text-sm font-semibold">
          <Icon d={I.receipt} className="mr-1.5 inline h-4 w-4 text-[var(--accent)]" />
          What for?
        </label>
        <input
          id="exp-title"
          {...FIELDS.createExpense.title}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="e.g. Dinner at the hotel, Rickshaw fares"
          className="mt-1.5 w-full rounded-2xl border border-[var(--border)] bg-[var(--bg)] px-3.5 py-3 focus:border-[var(--accent)] focus:outline-none"
        />
        <div className="mt-5">
          <label htmlFor="exp-amount" className="block text-sm font-semibold">
            <Icon d={I.wallet} className="mr-1.5 inline h-4 w-4 text-[var(--accent)]" />
            Amount
          </label>
          <div className="mt-2 rounded-2xl border-2 border-[var(--accent)] bg-[var(--accent-soft)] px-3.5 py-2 transition focus-within:shadow-md">
            <div className="flex items-baseline gap-2">
              <span className="font-ledger text-lg font-bold text-[var(--accent-strong)]">
                Rs.
              </span>
              <input
                id="exp-amount"
                {...FIELDS.createExpense.amount}
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                inputMode="numeric"
                placeholder="0"
                className="font-ledger w-full min-w-0 bg-transparent text-2xl font-bold placeholder:text-[var(--dim)] focus:outline-none"
              />
            </div>
            <p className="mt-1 flex items-center gap-1.5 text-xs font-medium text-[var(--accent-strong)]">
              <Icon d={I.scale} className="h-3.5 w-3.5 shrink-0" />
              {split.mode === "exact" ? (
                <span>Split by exact amounts — set them per person below.</span>
              ) : split.mode === "percent" ? (
                <span>Split by percentages — set them per person below.</span>
              ) : perPerson != null ? (
                <span>
                  About {rs(perPerson)} each — split between {split.memberIds.length}{" "}
                  {split.memberIds.length === 1 ? "person" : "people"}
                </span>
              ) : (
                <span>Split equally between the people you pick below.</span>
              )}
            </p>
          </div>
        </div>
        <div className="mt-5">
          <label htmlFor="exp-date" className="block text-sm font-semibold">
            <Icon d={I.calendar} className="mr-1.5 inline h-4 w-4 text-[var(--accent)]" />
            Date
          </label>
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <button
              type="button"
              aria-pressed={date === today}
              onClick={() => setDate(today)}
              className={`rounded-full border px-4 py-2 text-sm transition active:scale-[0.97] ${
                date === today
                  ? "border-transparent bg-[var(--accent)] font-semibold text-white shadow-md"
                  : "border-[var(--border)] bg-[var(--surface)]"
              }`}
            >
              Today
            </button>
            <button
              type="button"
              aria-pressed={date === yesterday}
              onClick={() => setDate(yesterday)}
              className={`rounded-full border px-4 py-2 text-sm transition active:scale-[0.97] ${
                date === yesterday
                  ? "border-transparent bg-[var(--accent)] font-semibold text-white shadow-md"
                  : "border-[var(--border)] bg-[var(--surface)]"
              }`}
            >
              Yesterday
            </button>
            <input
              id="exp-date"
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="rounded-full border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2 text-sm focus:border-[var(--accent)] focus:outline-none"
            />
          </div>
          {date && date !== today && date !== yesterday && (
            <p className="mt-2 text-sm text-[var(--dim)]">{prettyDate(date)}</p>
          )}
        </div>
        <CategoryPicker detail={d} value={category} onChange={setCategory} />
        {payerId != null && (
          <SplitEditor
            members={d.members}
            payerId={payerId}
            amount={Number(amount) || 0}
            state={split}
            onChange={setSplit}
          />
        )}
        <label htmlFor="exp-note" className="mt-5 block text-sm font-semibold">
          Note <span className="font-normal text-[var(--dim)]">(optional)</span>
        </label>
        <input
          id="exp-note"
          {...FIELDS.createExpense.note}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          className="mt-1.5 w-full rounded-2xl border border-[var(--border)] bg-[var(--bg)] px-3.5 py-3 focus:border-[var(--accent)] focus:outline-none"
        />
        {formError && (
          <p className="mt-4 rounded-xl bg-[var(--bad-soft)] px-3.5 py-2.5 text-sm font-medium text-[var(--bad)]">
            {formError}
          </p>
        )}
        <button
          type="submit"
          disabled={create.isPending}
          className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-[var(--accent)] px-4 py-3.5 text-base font-bold text-white shadow-md disabled:opacity-60"
        >
          {create.isPending ? (
            "Adding…"
          ) : (
            <>
              <Icon d={I.plus} className="h-5 w-5" /> Add expense
            </>
          )}
        </button>
      </form>
    </div>
  );
}

/* ---------------------------- Monthly summary ---------------------------- */

function monthLabel(ym: string): string {
  const [y = 1970, m = 1] = ym.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString(undefined, {
    month: "long",
    year: "numeric",
  });
}

function shiftMonth(ym: string, delta: number): string {
  const [y = 1970, m = 1] = ym.split("-").map(Number);
  const dt = new Date(y, m - 1 + delta, 1);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}`;
}

function SummaryScreen({ groupId, go }: { groupId: number; go: (r: Route) => void }) {
  const detail = useQuery({ queryKey: ["group", groupId], queryFn: () => api.getGroup({ groupId }) });
  const [month, setMonth] = useState(() => todayStr().slice(0, 7));
  const [copied, setCopied] = useState(false);
  const back = () => go({ name: "group", groupId, tab: "overview" });
  const d = detail.data;

  if (detail.isPending) {
    return (
      <div className="px-4 pt-4">
        <ScreenHeader title="Monthly summary" onBack={back} backLabel="Overview" />
        <p className="text-sm text-[var(--dim)]">Loading…</p>
      </div>
    );
  }
  if (detail.error || !d) {
    return (
      <div className="px-4 pt-4">
        <ScreenHeader title="Monthly summary" onBack={back} backLabel="Overview" />
        <p className="text-sm text-[var(--bad)]">
          {detail.error ? errText(detail.error) : "Group not found."}
        </p>
      </div>
    );
  }

  const monthExpenses = d.expenses.filter(
    (e) => e.status !== "cancelled" && e.expense_date.startsWith(month),
  );
  const total = monthExpenses.reduce((s, e) => s + e.amount, 0);
  const byCategory = new Map<string, { total: number; count: number }>();
  const byPayer = new Map<number, { name: string; total: number; count: number }>();
  for (const e of monthExpenses) {
    const c = byCategory.get(e.category) ?? { total: 0, count: 0 };
    c.total += e.amount;
    c.count += 1;
    byCategory.set(e.category, c);
    const p = byPayer.get(e.payer_member_id) ?? { name: e.payer_name, total: 0, count: 0 };
    p.total += e.amount;
    p.count += 1;
    byPayer.set(e.payer_member_id, p);
  }
  const categoryRows = [...byCategory.entries()].sort((a, b) => b[1].total - a[1].total);
  const payerRows = [...byPayer.values()].sort((a, b) => b.total - a.total);
  const pairs = nettedPairDebts({ ...d, expenses: monthExpenses });
  const meId = d.me_member_id;
  const pairLine = (p: NettedPair) =>
    `${p.debtorId === meId ? "You" : p.debtorName} → ${p.creditorId === meId ? "You" : p.creditorName} · ${rs(p.amount)}`;

  const lines = [
    `${d.group.name} — ${monthLabel(month)}`,
    `Total spent: ${rs(total)} (${monthExpenses.length} ${monthExpenses.length === 1 ? "expense" : "expenses"})`,
    "",
    "By category:",
    ...(categoryRows.length
      ? categoryRows.map(([name, c]) => `${name} — ${rs(c.total)} (${c.count})`)
      : ["None"]),
    "",
    "Who paid:",
    ...(payerRows.length
      ? payerRows.map((p) => `${p.name} — ${rs(p.total)} (${p.count})`)
      : ["None"]),
    "",
    "Who owes whom:",
    ...(pairs.length ? pairs.map(pairLine) : ["All settled up"]),
  ];
  const summaryText = lines.join("\n");

  const copySummary = async () => {
    try {
      await navigator.clipboard.writeText(summaryText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };
  const downloadSummary = () => {
    const blob = new Blob([summaryText], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${d.group.name}-${month}-summary.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="px-4 pt-4">
      <ScreenHeader title="Monthly summary" onBack={back} backLabel="Overview" />
      <div className="flex items-center justify-between gap-2">
        <button
          onClick={() => setMonth((m) => shiftMonth(m, -1))}
          aria-label="Previous month"
          className="flex h-10 w-10 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)]"
        >
          <Icon d={I.chevron} className="h-5 w-5 rotate-180" />
        </button>
        <p className="font-ledger text-xl font-bold">{monthLabel(month)}</p>
        <button
          onClick={() => setMonth((m) => shiftMonth(m, 1))}
          disabled={month >= todayStr().slice(0, 7)}
          aria-label="Next month"
          className="flex h-10 w-10 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)] disabled:opacity-40"
        >
          <Icon d={I.chevron} className="h-5 w-5" />
        </button>
      </div>

      <div className="card-shadow mt-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
        <p className="text-xs font-semibold uppercase tracking-wide text-[var(--dim)]">
          Total spent
        </p>
        <p className="font-ledger mt-1 text-3xl font-bold">{rs(total)}</p>
        <p className="text-xs text-[var(--dim)]">
          {monthExpenses.length} {monthExpenses.length === 1 ? "expense" : "expenses"} · cancelled
          ones are not counted
        </p>
        <div className="mt-3 flex gap-2">
          <button
            onClick={copySummary}
            className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[var(--accent)] px-4 py-2.5 text-sm font-semibold text-white"
          >
            <Icon d={I.copy} className="h-4 w-4" /> {copied ? "Copied" : "Copy summary"}
          </button>
          <button
            onClick={downloadSummary}
            className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 text-sm font-semibold"
          >
            <Icon d={I.download} className="h-4 w-4" /> Download .txt
          </button>
        </div>
      </div>

      {monthExpenses.length === 0 ? (
        <p className="mt-4 rounded-xl bg-[var(--surface-alt)] p-3 text-sm text-[var(--dim)]">
          No expenses in {monthLabel(month)}.
        </p>
      ) : (
        <>
          <section
            aria-label="By category"
            className="card-shadow mt-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4"
          >
            <h2 className="font-ledger text-lg font-bold">By category</h2>
            <div className="mt-2 divide-y divide-[var(--border)]">
              {categoryRows.map(([name, c]) => (
                <div key={name} className="flex items-baseline justify-between gap-3 py-2.5 text-sm">
                  <p>
                    <span className="font-semibold">{name}</span>{" "}
                    <span className="text-[var(--dim)]">· {c.count}</span>
                  </p>
                  <p className="font-ledger font-bold">{rs(c.total)}</p>
                </div>
              ))}
            </div>
          </section>

          <section
            aria-label="Who paid"
            className="card-shadow mt-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4"
          >
            <h2 className="font-ledger text-lg font-bold">Who paid</h2>
            <div className="mt-2 divide-y divide-[var(--border)]">
              {payerRows.map((p) => (
                <div key={p.name} className="flex items-center gap-2.5 py-2.5 text-sm">
                  <Avatar name={p.name} size="sm" />
                  <p className="min-w-0 flex-1">
                    <span className="font-semibold">{p.name}</span>{" "}
                    <span className="text-[var(--dim)]">· {p.count}</span>
                  </p>
                  <p className="font-ledger font-bold">{rs(p.total)}</p>
                </div>
              ))}
            </div>
          </section>

          <section
            aria-label="Who owes whom this month"
            className="card-shadow mt-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4"
          >
            <h2 className="font-ledger text-lg font-bold">Who owes whom</h2>
            {pairs.length === 0 ? (
              <p className="mt-2 text-sm font-medium text-[var(--good)]">All settled up</p>
            ) : (
              <div className="mt-2 divide-y divide-[var(--border)]">
                {pairs.map((p) => (
                  <div
                    key={`${p.debtorId}-${p.creditorId}`}
                    className="flex items-center gap-2 py-2.5 text-sm"
                  >
                    <p className="min-w-0 flex-1 font-semibold">{pairLine(p).split(" · ")[0]}</p>
                    <p className="font-ledger shrink-0 font-bold">{rs(p.amount)}</p>
                  </div>
                ))}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}

function EditExpenseScreen({
  groupId,
  expenseId,
  go,
}: {
  groupId: number;
  expenseId: number;
  go: (r: Route) => void;
}) {
  const queryClient = useQueryClient();
  const detail = useQuery({ queryKey: ["group", groupId], queryFn: () => api.getGroup({ groupId }) });
  const [title, setTitle] = useState("");
  const [amount, setAmount] = useState("");
  const [category, setCategory] = useState("Other");
  const [split, setSplit] = useState<SplitState>({ mode: "equal", memberIds: [], values: {} });
  const [date, setDate] = useState(todayStr());
  const [note, setNote] = useState("");
  const [formError, setFormError] = useState("");
  const initialized = useRef(false);
  const d = detail.data;
  const expense = d?.expenses.find((e) => e.id === expenseId);
  const payerId = d?.me_member_id ?? null;

  useEffect(() => {
    if (!expense || initialized.current) return;
    initialized.current = true;
    setTitle(expense.title);
    setAmount(String(expense.amount));
    setCategory(expense.category);
    setDate(expense.expense_date);
    setNote(expense.note);
    const memberIds = expense.shares.map((s) => s.member_id);
    // Start in Equal when the current shares are exactly the equal split;
    // otherwise start in Exact amounts with the current amounts filled in.
    const equal = splitAmounts(expense.amount, expense.payer_member_id, {
      mode: "equal",
      memberIds,
      values: {},
    });
    const isEqual = expense.shares.every(
      (s) => (equal.get(s.member_id) ?? 0) === s.share_amount,
    );
    if (isEqual) {
      setSplit({ mode: "equal", memberIds, values: {} });
    } else {
      const values: Record<number, string> = {};
      for (const s of expense.shares) values[s.member_id] = String(s.share_amount);
      setSplit({ mode: "exact", memberIds, values });
    }
  }, [expense]);

  const save = useMutation({
    mutationFn: async () =>
      await api.updateExpense({
        expenseId,
        title: title.trim(),
        amount: Number(amount),
        category,
        expenseDate: date,
        note: note.trim(),
        splitMode: split.mode,
        memberIds: split.memberIds,
        splitValues: payerId != null ? buildSplitValues(payerId, split) : [],
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["group", groupId] });
      void queryClient.invalidateQueries({ queryKey: ["groups"] });
      go({ name: "group", groupId, tab: "expenses", focusExpenseId: expenseId });
    },
    onError: (e) => setFormError(errText(e)),
  });

  const back = () => go({ name: "group", groupId, tab: "expenses", focusExpenseId: expenseId });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setFormError("What was this expense for?");
      return;
    }
    const amt = Number(amount);
    if (!Number.isFinite(amt) || amt < 1 || !Number.isInteger(amt)) {
      setFormError("Enter the amount in whole rupees.");
      return;
    }
    if (payerId == null) {
      setFormError("You need to be a member of this group to edit an expense.");
      return;
    }
    const problem = splitProblem(amt, payerId, split);
    if (problem) {
      setFormError(problem);
      return;
    }
    if (!date) {
      setFormError("Pick the date of the expense.");
      return;
    }
    save.mutate();
  };

  if (detail.isPending) {
    return (
      <div className="px-4 pt-4">
        <ScreenHeader title="Edit expense" onBack={back} backLabel="Expenses" />
        <p className="text-sm text-[var(--dim)]">Loading…</p>
      </div>
    );
  }
  if (detail.error || !d || !expense) {
    return (
      <div className="px-4 pt-4">
        <ScreenHeader title="Edit expense" onBack={back} backLabel="Expenses" />
        <p className="text-sm text-[var(--bad)]">
          {detail.error ? errText(detail.error) : "That expense no longer exists."}
        </p>
      </div>
    );
  }
  if (expense.payer_member_id !== payerId) {
    return (
      <div className="px-4 pt-4">
        <ScreenHeader title="Edit expense" onBack={back} backLabel="Expenses" />
        <div className="card-shadow rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-5 text-sm text-[var(--dim)]">
          Only {expense.payer_name}, who added this expense, can edit it.
        </div>
      </div>
    );
  }
  if (expense.status !== "active") {
    return (
      <div className="px-4 pt-4">
        <ScreenHeader title="Edit expense" onBack={back} backLabel="Expenses" />
        <div className="card-shadow rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-5 text-sm text-[var(--dim)]">
          This expense is {expense.status === "cancelled" ? "cancelled" : "being cancelled"}, so
          it can't be edited.
        </div>
      </div>
    );
  }

  const today = todayStr();
  const yesterday = dateStrOffset(-1);

  return (
    <div className="px-4 pt-4">
      <ScreenHeader
        title="Edit expense"
        subtitle="Shares you change go back to that person for approval. Paid shares never change."
        onBack={back}
        backLabel="Expenses"
      />
      <form
        onSubmit={submit}
        className="card-shadow rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6"
      >
        <label htmlFor="edit-exp-title" className="block text-sm font-semibold">
          <Icon d={I.receipt} className="mr-1.5 inline h-4 w-4 text-[var(--accent)]" />
          What for?
        </label>
        <input
          id="edit-exp-title"
          {...FIELDS.createExpense.title}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          className="mt-1.5 w-full rounded-2xl border border-[var(--border)] bg-[var(--bg)] px-3.5 py-3 focus:border-[var(--accent)] focus:outline-none"
        />
        <div className="mt-5">
          <label htmlFor="edit-exp-amount" className="block text-sm font-semibold">
            <Icon d={I.wallet} className="mr-1.5 inline h-4 w-4 text-[var(--accent)]" />
            Amount
          </label>
          <div className="mt-2 rounded-2xl border-2 border-[var(--accent)] bg-[var(--accent-soft)] px-3.5 py-2 transition focus-within:shadow-md">
            <div className="flex items-baseline gap-2">
              <span className="font-ledger text-lg font-bold text-[var(--accent-strong)]">Rs.</span>
              <input
                id="edit-exp-amount"
                {...FIELDS.createExpense.amount}
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                inputMode="numeric"
                placeholder="0"
                className="font-ledger w-full min-w-0 bg-transparent text-2xl font-bold placeholder:text-[var(--dim)] focus:outline-none"
              />
            </div>
          </div>
        </div>
        <div className="mt-5">
          <label htmlFor="edit-exp-date" className="block text-sm font-semibold">
            <Icon d={I.calendar} className="mr-1.5 inline h-4 w-4 text-[var(--accent)]" />
            Date
          </label>
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <button
              type="button"
              aria-pressed={date === today}
              onClick={() => setDate(today)}
              className={`rounded-full border px-4 py-2 text-sm transition active:scale-[0.97] ${
                date === today
                  ? "border-transparent bg-[var(--accent)] font-semibold text-white shadow-md"
                  : "border-[var(--border)] bg-[var(--surface)]"
              }`}
            >
              Today
            </button>
            <button
              type="button"
              aria-pressed={date === yesterday}
              onClick={() => setDate(yesterday)}
              className={`rounded-full border px-4 py-2 text-sm transition active:scale-[0.97] ${
                date === yesterday
                  ? "border-transparent bg-[var(--accent)] font-semibold text-white shadow-md"
                  : "border-[var(--border)] bg-[var(--surface)]"
              }`}
            >
              Yesterday
            </button>
            <input
              id="edit-exp-date"
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="rounded-full border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2 text-sm focus:border-[var(--accent)] focus:outline-none"
            />
          </div>
          {date && date !== today && date !== yesterday && (
            <p className="mt-2 text-sm text-[var(--dim)]">{prettyDate(date)}</p>
          )}
        </div>
        <CategoryPicker detail={d} value={category} onChange={setCategory} />
        {payerId != null && (
          <SplitEditor
            members={d.members}
            payerId={payerId}
            amount={Number(amount) || 0}
            state={split}
            onChange={setSplit}
          />
        )}
        <label htmlFor="edit-exp-note" className="mt-5 block text-sm font-semibold">
          Note <span className="font-normal text-[var(--dim)]">(optional)</span>
        </label>
        <input
          id="edit-exp-note"
          {...FIELDS.createExpense.note}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          className="mt-1.5 w-full rounded-2xl border border-[var(--border)] bg-[var(--bg)] px-3.5 py-3 focus:border-[var(--accent)] focus:outline-none"
        />
        {formError && (
          <p className="mt-4 rounded-xl bg-[var(--bad-soft)] px-3.5 py-2.5 text-sm font-medium text-[var(--bad)]">
            {formError}
          </p>
        )}
        <button
          type="submit"
          disabled={save.isPending}
          className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-[var(--accent)] px-4 py-3.5 text-base font-bold text-white shadow-md disabled:opacity-60"
        >
          {save.isPending ? "Saving…" : "Save changes"}
        </button>
      </form>
    </div>
  );
}

/* ------------------------------- Group shell ------------------------------- */

function GroupShell({
  groupId,
  tab,
  focusExpenseId,
  focusSection,
  expenseFilter,
  go,
}: {
  groupId: number;
  tab: GroupTab;
  focusExpenseId?: number;
  focusSection?: BalanceSection;
  expenseFilter?: "mine";
  go: (r: Route) => void;
}) {
  const detail = useQuery({ queryKey: ["group", groupId], queryFn: () => api.getGroup({ groupId }) });

  if (detail.isPending) {
    return (
      <div className="px-4 pt-6">
        <p className="text-sm text-[var(--dim)]">Loading group…</p>
      </div>
    );
  }
  if (detail.error || !detail.data) {
    const msg = detail.error ? errText(detail.error) : "Group not found.";
    const notMember = msg.toLowerCase().includes("not a member");
    return (
      <div className="px-4 pt-4">
        <ScreenHeader title="Group" onBack={() => go({ name: "home" })} backLabel="Your groups" />
        <div className="card-shadow rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-5">
          <p className="font-ledger text-lg font-bold">
            {notMember ? "You're not a member of this group" : "Couldn't open this group"}
          </p>
          <p className="mt-1 text-sm text-[var(--dim)]">
            {notMember
              ? "Groups are private — only their members can see them and their expenses. If a friend invited you, join with the group's invite code and wait for the admin to approve you."
              : msg}
          </p>
          {notMember && (
            <button
              onClick={() => go({ name: "join" })}
              className="mt-4 rounded-xl bg-[var(--accent)] px-4 py-2.5 text-sm font-semibold text-white"
            >
              Join with an invite code
            </button>
          )}
        </div>
      </div>
    );
  }

  const d = detail.data;
  const meMember = d.members.find((m) => m.id === d.me_member_id);
  const tabs: { key: GroupTab; label: string; icon: string; badge?: number }[] = [
    { key: "overview", label: "Overview", icon: I.home },
    {
      key: "expenses",
      label: "Expenses",
      icon: I.receipt,
      badge: d.balances.find((b) => b.member_id === d.me_member_id)?.pending_approval_count || undefined,
    },
    { key: "balances", label: "Balances", icon: I.scale },
    {
      key: "members",
      label: "Members",
      icon: I.users,
      badge: d.group.pending_join_requests || undefined,
    },
  ];

  return (
    <div>
      {/* Group header band */}
      <div className="rounded-b-[28px] bg-[var(--band)] px-5 pb-5 pt-5 text-[var(--band-text)]">
        <button
          onClick={() => go({ name: "home" })}
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-[var(--band-dim)]"
        >
          <Icon d={I.back} className="h-4 w-4" /> Your groups
        </button>
        <div className="mt-3 flex items-start gap-3">
          <Avatar name={d.group.name} size="lg" />
          <div className="min-w-0">
            <h1 className="font-ledger text-2xl font-bold leading-tight">{d.group.name}</h1>
            {d.group.context && <p className="text-sm text-[var(--band-dim)]">{d.group.context}</p>}
            <p className="mt-1 text-sm text-[var(--band-dim)]">
              {d.group.member_count} {d.group.member_count === 1 ? "member" : "members"} ·{" "}
              {d.group.expense_count} {d.group.expense_count === 1 ? "expense" : "expenses"} · You are{" "}
              {meMember?.name}
              {meMember?.role === "admin" ? ", the admin" : ""}
            </p>
          </div>
        </div>
      </div>

      {/* Tab bar */}
      <div className="sticky top-0 z-10 bg-[var(--bg)] px-4 pb-2 pt-3">
        <div
          role="tablist"
          aria-label="Group sections"
          className="grid grid-cols-4 gap-1 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-1"
        >
          {tabs.map((t) => (
            <button
              key={t.key}
              role="tab"
              aria-selected={tab === t.key}
              onClick={() => go({ name: "group", groupId, tab: t.key })}
              className={`relative flex flex-col items-center gap-0.5 rounded-xl px-1 py-2 text-xs font-semibold ${
                tab === t.key ? "bg-[var(--accent)] text-white" : "text-[var(--dim)]"
              }`}
            >
              <Icon d={t.icon} className="h-5 w-5" />
              {t.label}
              {t.badge != null && t.badge > 0 && (
                <span className="absolute right-1.5 top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--warn)] px-1 text-[10px] font-bold text-white">
                  {t.badge}
                </span>
              )}
            </button>
          ))}
        </div>
      </div>

      <div className="px-4 pb-10 pt-1">
        {/* All four tabs stay mounted (inactive ones hidden) so switching
            tabs and coming back keeps your place: expanded Balances
            sections, the Expenses filter/search and opened expense cards
            are all still as you left them. */}
        <div className={tab === "overview" ? "" : "hidden"}>
          <OverviewTab detail={d} go={go} />
        </div>
        <div className={tab === "expenses" ? "" : "hidden"}>
          <ExpensesTab
            detail={d}
            go={go}
            focusExpenseId={focusExpenseId}
            initialFilter={expenseFilter}
          />
        </div>
        <div className={tab === "balances" ? "" : "hidden"}>
          <BalancesTab detail={d} go={go} focusSection={focusSection} />
        </div>
        <div className={tab === "members" ? "" : "hidden"}>
          <MembersTab detail={d} go={go} />
        </div>
      </div>
    </div>
  );
}

/* ----------------------------------- App ----------------------------------- */

/**
 * Last-resort safety net. Without a boundary anywhere in the tree, a
 * single throw while rendering or in an effect unmounts everything and
 * leaves a completely blank page with no way back — which is how a
 * broken Google-button load after switching profiles presented. This
 * boundary catches anything that slips through and always offers two
 * working exits: reload the app, or clear the stuck profile and return
 * to the sign-in screen (the escape a profile-specific failure needs).
 */
class AppErrorBoundary extends Component<
  { children: ReactNode },
  { hasError: boolean; clearing: boolean }
> {
  state = { hasError: false, clearing: false };

  static getDerivedStateFromError(): { hasError: boolean; clearing: boolean } {
    return { hasError: true, clearing: false };
  }

  componentDidCatch(error: unknown) {
    // Keep the failure visible in the console for diagnosis; the user
    // only ever sees the recovery screen below.
    console.error("Group Expense Splitter crashed:", error);
  }

  render() {
    if (!this.state.hasError) return this.props.children;
    return (
      <div className="min-h-screen bg-[var(--bg)] px-4 pt-10 text-[var(--text)]">
        <div className="card-shadow mx-auto max-w-md rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-6">
          <p className="font-ledger text-xl font-bold">Something went wrong</p>
          <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
            The app hit a problem and couldn't show this screen. Your groups
            and expenses are saved — nothing is lost. Reload the app, or go
            back to the sign-in screen and pick your profile again.
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-5 w-full rounded-xl bg-[var(--accent)] px-4 py-3 font-semibold text-white"
          >
            Reload the app
          </button>
          <button
            type="button"
            disabled={this.state.clearing}
            onClick={() => {
              this.setState({ clearing: true });
              // Clear the active profile server-side too: if the stuck
              // profile is what broke, a plain reload would land straight
              // back on the same crash. Reload either way afterwards.
              void api
                .clearProfile({})
                .catch(() => undefined)
                .finally(() => window.location.reload());
            }}
            className="mt-3 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-4 py-3 font-semibold disabled:opacity-60"
          >
            {this.state.clearing ? "Going to sign-in…" : "Back to sign-in"}
          </button>
        </div>
      </div>
    );
  }
}

export function App() {
  return (
    <AppErrorBoundary>
      <AppShell />
    </AppErrorBoundary>
  );
}

function AppShell() {
  const [route, setRoute] = useState<Route>({ name: "home" });
  const go = (r: Route) => {
    setRoute(r);
    window.scrollTo({ top: 0 });
  };
  const profileQuery = useQuery({ queryKey: ["profile"], queryFn: () => api.getProfile({}) });

  const activeProfile = profileQuery.data?.profile ?? null;
  const fullBleed =
    activeProfile != null &&
    (route.name === "home" || route.name === "group" || route.name === "person");

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className={`mx-auto w-full ${fullBleed ? "max-w-2xl" : "max-w-2xl pb-10"}`}>
        {profileQuery.isPending ? (
          <p className="px-4 pt-6 text-sm text-[var(--dim)]">Loading…</p>
        ) : profileQuery.error && !profileQuery.data ? (
          <div className="mx-auto max-w-md px-4 pt-10">
            <div className="card-shadow rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-6">
              <p className="font-ledger text-xl font-bold">Couldn't load the app</p>
              <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
                {errText(profileQuery.error)} Check your connection and try
                again — your groups and expenses are saved.
              </p>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="mt-5 w-full rounded-xl bg-[var(--accent)] px-4 py-3 font-semibold text-white"
              >
                Reload the app
              </button>
            </div>
          </div>
        ) : activeProfile == null ? (
          <ProfileScreen />
        ) : route.name === "home" ? (
          <GroupsHome go={go} profile={activeProfile} />
        ) : route.name === "create" ? (
          <CreateGroupScreen go={go} />
        ) : route.name === "join" ? (
          <JoinGroupScreen go={go} profile={activeProfile} />
        ) : route.name === "group" ? (
          <GroupShell
            groupId={route.groupId}
            tab={route.tab}
            focusExpenseId={route.focusExpenseId}
            focusSection={route.focusSection}
            expenseFilter={route.expenseFilter}
            go={go}
          />
        ) : route.name === "person" ? (
          <PersonScreen
            groupId={route.groupId}
            memberId={route.memberId}
            fromSection={route.fromSection}
            fromPersonId={route.fromPersonId}
            go={go}
          />
        ) : route.name === "add-expense" ? (
          <AddExpenseScreen groupId={route.groupId} fromTab={route.fromTab} go={go} />
        ) : route.name === "edit-expense" ? (
          <EditExpenseScreen groupId={route.groupId} expenseId={route.expenseId} go={go} />
        ) : route.name === "summary" ? (
          <SummaryScreen groupId={route.groupId} go={go} />
        ) : (
          <AddMemberScreen groupId={route.groupId} go={go} />
        )}
      </main>
    </div>
  );
}
