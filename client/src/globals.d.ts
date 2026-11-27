declare module "*.css";

/* Minimal Google Identity Services surface used by the sign-in button:
   the gsi/client script sets `window.google.accounts.id`. */
interface GoogleCredentialResponse {
  credential?: string;
  select_by?: string;
}

interface GoogleTokenResponse {
  access_token?: string;
  error?: string;
}

interface GoogleTokenClient {
  requestAccessToken: (overrides?: { prompt?: string }) => void;
}

/** The moment notification GSI passes to a `prompt()` listener: whether
 * the One Tap / FedCM prompt was displayed, not displayed, skipped, or
 * dismissed. */
interface GooglePromptMomentNotification {
  isDisplayed: () => boolean;
  isNotDisplayed: () => boolean;
  isSkippedMoment: () => boolean;
  isDismissedMoment: () => boolean;
}

interface Window {
  google?: {
    accounts: {
      id: {
        initialize: (config: {
          client_id: string;
          callback: (response: GoogleCredentialResponse) => void;
          /** FedCM on: the browser itself runs the account chooser, with
           * no separate sign-in window that an embedded window can lose
           * (the popup flow kept reporting "closed before finishing"). */
          use_fedcm_for_button?: boolean;
        }) => void;
        renderButton: (
          parent: HTMLElement,
          options: Record<string, string | number>,
        ) => void;
        prompt: (
          momentListener?: (
            notification: GooglePromptMomentNotification,
          ) => void,
        ) => void;
      };
      oauth2: {
        initTokenClient: (config: {
          client_id: string;
          scope: string;
          callback: (response: GoogleTokenResponse) => void;
          error_callback?: (error: { type?: string; message?: string }) => void;
        }) => GoogleTokenClient;
      };
    };
  };
}
