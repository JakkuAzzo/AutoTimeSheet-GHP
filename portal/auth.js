(function () {
  "use strict";

  var config = window.GMT_APP_CONFIG && window.GMT_APP_CONFIG.entraSpaAuth;
  var authReadyResolve;
  var profileReadyResolve;
  window.GMT_PORTAL_AUTH_READY = new Promise(function (resolve) {
    authReadyResolve = resolve;
  });
  window.GMT_PORTAL_PROFILE_READY = new Promise(function (resolve) {
    profileReadyResolve = resolve;
  });

  function initViewportEffects(root) {
    var viewportEffects = window.GMTViewportEffects;
    if (viewportEffects && typeof viewportEffects.init === "function") viewportEffects.init(root);
  }

  if (!config || !config.enabled) {
    authReadyResolve({});
    profileReadyResolve({});
    var unavailableMain = document.querySelector("main");
    if (unavailableMain) unavailableMain.hidden = false;
    initViewportEffects(unavailableMain);
    return;
  }

  var appMain = document.querySelector("main");

  function ensureSignOutButton() {
    var existing = document.getElementById("portal-sign-out");
    if (existing) return existing;
    var host = document.querySelector(".header-actions") || document.querySelector(".audit-brand > div") || document.querySelector("header");
    if (!host) return null;
    var button = document.createElement("button");
    button.type = "button";
    button.id = "portal-sign-out";
    button.textContent = "Sign out";
    button.hidden = true;
    if (!host.classList.contains("header-actions")) button.className = "top-link";
    host.appendChild(button);
    return button;
  }

  var signOutButton = ensureSignOutButton();
  var postSignInKey = "gmt.portal.postSignInPath";
  var authSessionKey = "gmt.portal.authenticated.v1";
  var profileKey = "gmt.portal.profile.v1";
  var status = document.createElement("p");
  status.className = "portal-auth-status";
  if (document.documentElement.classList.contains("portal-dashboard-document")) {
    status.classList.add("portal-auth-startup");
    status.setAttribute("aria-live", "polite");
  }
  status.setAttribute("role", "status");
  status.innerHTML = '<span class="portal-auth-spinner" aria-hidden="true"></span><strong data-auth-status-message>Signing in to the GMT Staff Portal…</strong><progress class="portal-auth-progress" aria-label="Loading the GMT Staff Portal"></progress><small data-auth-status-detail>On first sign-in, Microsoft may ask you to register Authenticator or a passkey. Keep your GMT account and this browser open until setup is complete.</small>';
  document.body.appendChild(status);

  var revealPromise = null;
  function revealApplication() {
    if (revealPromise) return revealPromise;
    revealPromise = (async function () {
      var isDashboard = document.documentElement.classList.contains("portal-dashboard-document");
      var message = status.querySelector("[data-auth-status-message]");
      var detail = status.querySelector("[data-auth-status-detail]");
      if (isDashboard) {
        if (message) message.textContent = "Loading your GMT dashboard…";
        if (detail) detail.textContent = "Checking your saved profile, calendar and dashboard records before opening the workspace.";
        // The dashboard's remaining scripts are deferred. Wait until all of
        // them have run before reading their readiness promises, otherwise a
        // fast cached SSO session can expose the shell before they register.
        var dashboardReady = (async function () {
          if (document.readyState !== "complete") {
            await new Promise(function (resolve) {
              window.addEventListener("load", resolve, { once: true });
            });
          }
          var startupPromises = [];
          if (window.GMT_PORTAL_PROFILE_READY) startupPromises.push(window.GMT_PORTAL_PROFILE_READY);
          if (window.GMT_PORTAL_CALENDAR_READY) startupPromises.push(window.GMT_PORTAL_CALENDAR_READY);
          if (window.GMT_PORTAL_DASHBOARD_READY) startupPromises.push(window.GMT_PORTAL_DASHBOARD_READY);
          await Promise.allSettled(startupPromises);
        }());
        var startupTimer;
        var startupResult = await Promise.race([
          dashboardReady.then(function () { return "ready"; }),
          new Promise(function (resolve) { startupTimer = window.setTimeout(function () { resolve("slow"); }, 30000); })
        ]);
        window.clearTimeout(startupTimer);
        if (startupResult === "slow") {
          if (message) message.textContent = "Your GMT dashboard is taking longer than expected to load.";
          if (detail) detail.textContent = "Your workspace is still protected while the profile, calendar and records finish loading. Reload to try again.";
          var retry = status.querySelector("[data-auth-startup-retry]");
          if (!retry) {
            retry = document.createElement("button");
            retry.type = "button";
            retry.setAttribute("data-auth-startup-retry", "");
            retry.textContent = "Reload dashboard";
            retry.addEventListener("click", function () { window.location.reload(); });
            status.appendChild(retry);
          }
          revealPromise = null;
          return;
        }
      }
      document.documentElement.dataset.gmtAuthenticated = "true";
      if (appMain) {
        // Safari can retain the initial hidden layout after an Entra redirect.
        appMain.hidden = false;
        appMain.removeAttribute("hidden");
        appMain.style.removeProperty("display");
        initViewportEffects(appMain);
      }
      if (status.isConnected) status.remove();
    }()).catch(function (error) {
      revealPromise = null;
      showFailure(error && error.message ? error.message : "The GMT dashboard could not be opened.");
    });
    return revealPromise;
  }

  window.addEventListener("pageshow", function () {
    if (document.documentElement.dataset.gmtAuthenticated === "true") {
      revealApplication();
    }
  });

  function showFailure(message) {
    status.textContent = message;
    var help = document.createElement("p");
    help.innerHTML = "<small>If Microsoft cannot complete first-time security setup, choose <em>Other ways to sign in</em> and ask the GMT administrator for a Temporary Access Pass. You can manage registered methods at <a href=\"https://mysignins.microsoft.com/security-info\" target=\"_blank\" rel=\"noopener\">Microsoft Security info</a>.</small>";
    var retry = document.createElement("button");
    retry.type = "button";
    retry.textContent = "Sign in";
    retry.addEventListener("click", function () {
      window.location.reload();
    });
    status.appendChild(document.createElement("br"));
    status.appendChild(help);
    status.appendChild(document.createElement("br"));
    status.appendChild(retry);
  }

  function loadMsal() {
    return new Promise(function (resolve, reject) {
      var script = document.createElement("script");
      script.src = "https://cdn.jsdelivr.net/npm/@azure/msal-browser@4.25.1/lib/msal-browser.min.js";
      script.async = true;
      script.onload = resolve;
      script.onerror = function () {
        reject(new Error("Microsoft sign-in library could not be loaded."));
      };
      document.head.appendChild(script);
    });
  }

  function portalRootPath() {
    return config.redirectPath.replace(/portal\/?$/, "");
  }

  function requestedPath() {
    var candidate = sessionStorage.getItem(postSignInKey) || "";
    return candidate.indexOf(portalRootPath()) === 0 ? candidate : "";
  }

  function recordIdentity(account) {
    try {
      var profile = JSON.parse(localStorage.getItem(profileKey) || "{}");
      // The authenticated Entra account is authoritative. Do not retain a
      // previous user's name when another account signs in on this browser.
      var claims = account.idTokenClaims || {};
      var accountName = "";
      var nameCandidates = [claims.name, account.name];
      for (var candidateIndex = 0; candidateIndex < nameCandidates.length; candidateIndex += 1) {
        var candidate = String(nameCandidates[candidateIndex] || "").trim();
        if (candidate && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(candidate)) {
          accountName = candidate;
          break;
        }
      }
      if (!accountName) {
        accountName = [claims.given_name || claims.givenName, claims.family_name || claims.familyName]
          .map(function (part) { return String(part || "").trim(); })
          .filter(Boolean)
          .join(" ");
      }
      var accountSubject = account.homeAccountId || "";
      var accountEmail = String(account.username || claims.preferred_username || claims.email || claims.upn || "").trim();
      // Keep a manually entered app name for the same account. The durable
      // profile is loaded from the Worker immediately after authentication;
      // retaining the cache here avoids a flash back to Microsoft's name.
      var sameAccount = profile.subject && profile.subject === accountSubject;
      var cachedName = String(profile.name || "").trim();
      if (sameAccount && cachedName && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cachedName)) {
        // The saved GMT app setting is authoritative for the display name.
      } else if (accountName) {
        profile.name = accountName;
      } else {
        profile.name = "";
      }
      profile.username = accountEmail;
      profile.subject = accountSubject;
      localStorage.setItem(profileKey, JSON.stringify(profile));
      renderIdentityLabels(profile);
      document.dispatchEvent(new CustomEvent("gmtportalidentity", { detail: profile }));
    } catch (_) {
      // The portal remains usable when browser storage is unavailable.
    }
  }

  function renderIdentityLabels(profile) {
    var identity = profile || {};
    var label = String(identity.name || identity.username || "").trim();
    document.querySelectorAll("[data-portal-identity-name]").forEach(function (element) {
      element.textContent = label;
      element.hidden = !label;
    });
  }

  function cachedProfile() {
    try {
      var profile = JSON.parse(localStorage.getItem(profileKey) || "{}");
      return profile && typeof profile === "object" && !Array.isArray(profile) ? profile : {};
    } catch (_) {
      return {};
    }
  }

  function saveCachedProfile(profile) {
    try {
      localStorage.setItem(profileKey, JSON.stringify(profile || {}));
      return true;
    } catch (_) {
      return false;
    }
  }

  function dispatchRemoteProfile(profile) {
    renderIdentityLabels(profile);
    document.dispatchEvent(new CustomEvent("gmtportalprofile", { detail: profile || {} }));
  }

  async function syncRemoteProfile() {
    var profile = cachedProfile();
    var endpoint = String(window.GMT_APP_CONFIG && window.GMT_APP_CONFIG.portalApiEndpoint || "").trim().replace(/\/+$/, "");
    if (!endpoint || !window.GMT_PORTAL_AUTH || typeof window.GMT_PORTAL_AUTH.acquireToken !== "function") {
      profileReadyResolve(profile);
      return profile;
    }
    try {
      var configuredScopes = window.GMT_APP_CONFIG && (window.GMT_APP_CONFIG.portalApiScopes || window.GMT_APP_CONFIG.portalHistoryScopes || window.GMT_APP_CONFIG.timesheetHistoryScopes);
      var requestedScopes = Array.isArray(configuredScopes)
        ? configuredScopes.map(function (scope) { return String(scope || "").trim(); }).filter(Boolean)
        : String(configuredScopes || "").split(/\s+/).map(function (scope) { return scope.trim(); }).filter(Boolean);
      var token = requestedScopes.length
        ? await window.GMT_PORTAL_AUTH.acquireToken(requestedScopes, { optional: true })
        : "";
      if (!token || typeof token !== "string") {
        profileReadyResolve(profile);
        return profile;
      }
      var response = await fetch(endpoint + "/api/profile", {
        method: "GET",
        credentials: "include",
        cache: "no-store",
        headers: { Accept: "application/json", Authorization: "Bearer " + token }
      });
      if (!response.ok) throw new Error("Profile request failed");
      var body = await response.json();
      var remote = body && body.profile && typeof body.profile === "object" ? body.profile : null;
      if (remote) {
        if (Object.prototype.hasOwnProperty.call(remote, "name")) {
          var remoteName = String(remote.name || "").trim();
          profile.name = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(remoteName) ? "" : remoteName;
        }
        if (Object.prototype.hasOwnProperty.call(remote, "notificationEmail")) {
          profile.notificationEmail = String(remote.notificationEmail || "").trim();
        }
        if (!profile.username && remote.username) profile.username = String(remote.username).trim();
        saveCachedProfile(profile);
        dispatchRemoteProfile(profile);
      }
    } catch (_) {
      // A profile read is best effort. The cached identity remains usable and
      // the account form reports save errors instead of claiming persistence.
    }
    profileReadyResolve(profile);
    return profile;
  }

  // Paint a cached identity immediately while the current Entra account is
  // being restored. The authenticated result below replaces it before the
  // protected application is revealed, so a prior account is never used for
  // data access.
  try {
    renderIdentityLabels(JSON.parse(localStorage.getItem(profileKey) || "{}"));
  } catch (_) {
    // A malformed profile is ignored; the authenticated result will replace it.
  }

  loadMsal().then(async function () {
    var redirectUri = window.location.origin + config.redirectPath;
    var msalApp = new window.msal.PublicClientApplication({
      auth: {
        clientId: config.clientId,
        authority: "https://login.microsoftonline.com/" + config.tenantId,
        redirectUri: redirectUri,
        navigateToLoginRequestUrl: false
      },
      cache: { cacheLocation: "sessionStorage" }
    });

    await msalApp.initialize();
    var result = await msalApp.handleRedirectPromise();
    var account = (result && result.account) || msalApp.getActiveAccount();
    var initialIdToken = result && result.idToken ? result.idToken : "";
    var rememberedAccountId = sessionStorage.getItem(authSessionKey) || "";

    // Only reuse an account that this tab explicitly authenticated. Do not
    // pick an arbitrary cached account from a shared browser session.
    if (!result && (!account || account.homeAccountId !== rememberedAccountId)) {
      account = null;
    }

    if (!account) {
      if (window.location.pathname !== config.redirectPath) {
        sessionStorage.setItem(postSignInKey, window.location.pathname + window.location.search + window.location.hash);
      }
      // Keep one id through the Microsoft redirect so retries do not duplicate the event.
      if (!sessionStorage.getItem("gmt.portal.pendingLoginActivity") && window.crypto && window.crypto.randomUUID) {
        sessionStorage.setItem("gmt.portal.pendingLoginActivity", window.crypto.randomUUID());
      }
      await msalApp.loginRedirect({
        scopes: ["openid", "profile", "email"],
        prompt: "select_account"
      });
      return;
    }

    if (account.tenantId !== config.tenantId) {
      throw new Error("This portal is restricted to GMT Microsoft 365 accounts.");
    }

    var permittedGroups = Array.isArray(config.allowedGroupIds) ? config.allowedGroupIds.filter(Boolean) : [];
    var accountGroups = account.idTokenClaims && Array.isArray(account.idTokenClaims.groups) ? account.idTokenClaims.groups : [];
    if (permittedGroups.length && !permittedGroups.some(function (groupId) {
      return accountGroups.indexOf(groupId) !== -1;
    })) {
      throw new Error("Your GMT account is not permitted to use this portal.");
    }

    msalApp.setActiveAccount(account);
    sessionStorage.setItem(authSessionKey, account.homeAccountId || account.username || "");
    recordIdentity(account);

    // The history resource is optional during normal portal sign-in so
    // employees are never surprised by a consent prompt. Accounts can start
    // an explicit, one-time connection from the protected history notice;
    // after Microsoft completes consent, the normal silent acquisition path
    // supplies the Flow token to the Worker.
    var historyConsentKey = "gmt.portal.historyConsentRequested";
    var connectHistoryRequested = false;
    try {
      connectHistoryRequested = new URLSearchParams(window.location.search || "").get("connect-history") === "1";
    } catch (_) {
      connectHistoryRequested = false;
    }
    var historyScopes = window.GMT_APP_CONFIG && Array.isArray(window.GMT_APP_CONFIG.timesheetHistoryScopes)
      ? window.GMT_APP_CONFIG.timesheetHistoryScopes.map(function (scope) { return String(scope || "").trim(); }).filter(Boolean)
      : [];
    if (connectHistoryRequested && historyScopes.length && !sessionStorage.getItem(historyConsentKey)) {
      sessionStorage.setItem(historyConsentKey, "true");
      var cleanHistoryUrl = new URL(window.location.href);
      cleanHistoryUrl.searchParams.delete("connect-history");
      try {
        // Use an existing delegated grant without forcing a password prompt.
        // Only fall back to interactive consent when Microsoft reports that
        // this account still needs permission or sign-in.
        try {
          await msalApp.acquireTokenSilent({ account: account, scopes: historyScopes });
          window.history.replaceState({}, "", cleanHistoryUrl.href);
          sessionStorage.removeItem(historyConsentKey);
        } catch (_) {
          await msalApp.acquireTokenRedirect({
            account: account,
            scopes: historyScopes,
            redirectStartPage: cleanHistoryUrl.href
          });
          return;
        }
      } catch (error) {
        sessionStorage.removeItem(historyConsentKey);
        throw error;
      }
    }
    if (!connectHistoryRequested) sessionStorage.removeItem(historyConsentKey);

    // Make the authenticated MSAL context available to protected portal
    // features. Tokens are acquired just-in-time for the configured scope;
    // no token is written to localStorage or exposed in the page. The Worker
    // can validate the SPA's signed ID token when a separate API permission
    // is unavailable, and will use a Flow Service access token when that
    // delegated permission is configured later.
    window.GMT_PORTAL_AUTH = {
      acquireToken: function (scopes) {
        var requestedScopes = Array.isArray(scopes) ? scopes.filter(Boolean) : [];
        var options = arguments.length > 1 && arguments[1] && typeof arguments[1] === "object" ? arguments[1] : {};
        var optional = options.optional === true;
        if (!requestedScopes.length) return Promise.resolve(initialIdToken);
        var oidcOnly = requestedScopes.every(function (scope) {
          return /^(openid|profile|email|offline_access)$/i.test(String(scope || "").trim());
        });
        var request = { account: account, scopes: requestedScopes };
        return msalApp.acquireTokenSilent(request)
          .catch(function (error) {
            if (optional) return { __gmtOptionalTokenFailure: true };
            // Use a redirect so Safari does not depend on a popup being
            // allowed by the browser when an interactive token request is needed.
            var code = String(error && error.errorCode || "").toLowerCase();
            var message = String(error && (error.errorMessage || error.message) || "").toLowerCase();
            if (code !== "invalid_grant" && code !== "interaction_required" && code !== "consent_required" && code !== "login_required"
              && message.indexOf("aadsts65001") === -1 && message.indexOf("consent") === -1) throw error;
            sessionStorage.setItem(postSignInKey, window.location.pathname + window.location.search + window.location.hash);
            // Let Entra decide whether consent is needed. Forcing prompt=consent
            // turns every recoverable interaction into a repeated permissions
            // screen, even when the account has already granted access.
            return msalApp.acquireTokenRedirect(Object.assign({}, request, {
              redirectStartPage: window.location.href
            }));
          })
          .then(function (tokenResult) {
            if (!tokenResult || tokenResult.__gmtOptionalTokenFailure) return "";
            // AuthenticationResult includes an ID token even when no API
            // access token is issued for the requested OIDC-only scopes. Use
            // that signed identity token for the first-party Worker; resource
            // access tokens remain preferred for any configured API scopes.
            var token = oidcOnly
              ? (tokenResult.idToken || tokenResult.accessToken)
              : (tokenResult.accessToken || tokenResult.idToken);
            return token || initialIdToken || "";
          });
      }
    };
    authReadyResolve(window.GMT_PORTAL_AUTH);
    // Only a successful portal login redirect starts this event. A failed log
    // remains pending for a later authenticated page load; it never blocks login.
    var pendingLoginActivity = sessionStorage.getItem("gmt.portal.pendingLoginActivity");
    if (result && result.account && pendingLoginActivity && !sessionStorage.getItem("gmt.portal.confirmedLoginActivity")) sessionStorage.setItem("gmt.portal.confirmedLoginActivity", pendingLoginActivity + ":" + (account.homeAccountId || account.username));
    if (pendingLoginActivity && sessionStorage.getItem("gmt.portal.confirmedLoginActivity") === pendingLoginActivity + ":" + (account.homeAccountId || account.username) && window.GMT_APP_CONFIG.portalApiEndpoint) {
      try {
        var activityScopes = window.GMT_APP_CONFIG.portalApiScopes || [];
        var activityToken = initialIdToken || await window.GMT_PORTAL_AUTH.acquireToken(activityScopes, { optional: true });
        if (activityToken) {
          var activityResponse = await fetch(String(window.GMT_APP_CONFIG.portalApiEndpoint).replace(/\/+$/, "") + "/api/activity/session", {
            method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + activityToken },
            body: JSON.stringify({ sessionId: pendingLoginActivity }), signal: AbortSignal.timeout(3000)
          });
          if (activityResponse.ok) {
            sessionStorage.removeItem("gmt.portal.pendingLoginActivity");
            sessionStorage.removeItem("gmt.portal.confirmedLoginActivity");
          }
        }
      } catch (_) { /* The portal remains usable if the activity service is unavailable. */ }
    }

    // Hydrate the durable account setting after the protected auth context is
    // ready. This keeps the app responsive while making the saved name and
    // copy address follow the user to another browser or device.
    syncRemoteProfile().catch(function () {
      profileReadyResolve(cachedProfile());
    });

    var returnTo = requestedPath();
    if (window.location.pathname === config.redirectPath && returnTo && returnTo !== window.location.pathname) {
      sessionStorage.removeItem(postSignInKey);
      window.location.replace(returnTo);
      return;
    }

    revealApplication();
    // Allow Safari to complete the redirect layout pass before revealing content.
    window.requestAnimationFrame(function () {
      window.requestAnimationFrame(revealApplication);
    });
    if (signOutButton) {
      signOutButton.hidden = false;
      signOutButton.addEventListener("click", async function () {
        signOutButton.disabled = true;
        signOutButton.textContent = "Signing out…";
        sessionStorage.removeItem(authSessionKey);
        sessionStorage.removeItem("gmt.portal.pendingLoginActivity");
        sessionStorage.removeItem("gmt.portal.confirmedLoginActivity");
        sessionStorage.removeItem(postSignInKey);
        msalApp.setActiveAccount(null);
        try {
          localStorage.removeItem(profileKey);
        } catch (_) {
          // A storage failure must not prevent the portal sign-out.
        }
        // Remove only this application's cached account. Do not call Microsoft's
        // global logout endpoint: the browser's Microsoft 365 session must remain
        // available for Outlook and other GMT services.
        var tokenCache = typeof msalApp.getTokenCache === "function" ? msalApp.getTokenCache() : null;
        try {
          if (tokenCache && typeof tokenCache.removeAccount === "function") {
            await tokenCache.removeAccount(account);
          }
        } catch (_) {
          // Cache cleanup is best effort; the portal session keys are already gone.
        }
        window.location.replace(window.location.origin + portalRootPath());
      }, { once: true });
    }
  }).catch(function (error) {
    profileReadyResolve(cachedProfile());
    showFailure(error && error.message ? error.message : "GMT Staff Portal sign-in could not be completed.");
  });
}());
