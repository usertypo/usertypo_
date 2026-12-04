/**
 * Auth client — Clerk load + session helpers.
 * Public API: window.usertypoAuth
 */
(function () {
    function getClerkConfig() {
        var root = window.USERTYPO_CONFIG || {};
        return root.clerk || window.USERTYPO_CLERK || null;
    }

    var config = getClerkConfig();
    if (!config || !config.publishableKey || !config.frontendApi) {
        console.error('[usertypo auth] Missing USERTYPO_CONFIG.clerk in js/config/public.js');
        return;
    }

    function refreshClerkConfig() {
        var next = getClerkConfig();
        if (next && next.publishableKey && next.frontendApi) {
            config = next;
        }
        return config;
    }

    var readyPromise = null;
    var listeners = [];
    var lastIdentityKey = null;
    var pendingSignUp = null;
    var pendingSignIn = null;
    var pendingSignInFactor = null;
    var pendingDisplayUsername = '';

    function notify(state) {
        listeners.forEach(function (fn) {
            try {
                fn(state);
            } catch (err) {
                console.error('[usertypo auth] listener error', err);
            }
        });
    }

    function getClerk() {
        return window.Clerk || null;
    }

    function getState() {
        var clerk = getClerk();
        return {
            isLoaded: !!(clerk && clerk.loaded),
            isSignedIn: !!(clerk && clerk.user),
            user: (clerk && clerk.user) || null,
            clerk: clerk,
        };
    }

    // Who is signed in, and which session/profile version. Token refreshes do not change this.
    function identityKey() {
        var clerk = getClerk();
        var user = clerk && clerk.user;
        if (!user) return 'signed-out';
        var session = clerk.session;
        return [
            user.id,
            user.updatedAt && typeof user.updatedAt.getTime === 'function'
                ? String(user.updatedAt.getTime())
                : String(user.updatedAt || ''),
            session && session.id ? session.id : '',
        ].join('|');
    }

    function formatError(err) {
        if (!err) return 'Something went wrong. Please try again.';
        if (typeof err === 'string') return err;
        if (err.code === 'email_already_exists' && err.message) {
            return err.message;
        }
        if (isIdentifierExistsError(err)) {
            return EMAIL_EXISTS_MESSAGE;
        }
        if (err.errors && err.errors.length) {
            return err.errors.map(function (e) { return e.longMessage || e.message; }).join(' ');
        }
        if (err.message) return err.message;
        return 'Something went wrong. Please try again.';
    }

    function loadScript(src, attrs) {
        return new Promise(function (resolve, reject) {
            var existing = document.querySelector('script[src="' + src + '"]');
            if (existing) {
                if (existing.dataset.loaded === '1') {
                    resolve();
                    return;
                }
                existing.addEventListener('load', function () { resolve(); }, { once: true });
                existing.addEventListener('error', function () {
                    reject(new Error('Failed to load ' + src));
                }, { once: true });
                return;
            }

            var script = document.createElement('script');
            script.src = src;
            script.async = true;
            script.crossOrigin = 'anonymous';
            if (attrs) {
                Object.keys(attrs).forEach(function (key) {
                    script.setAttribute(key, attrs[key]);
                });
            }
            script.onload = function () {
                script.dataset.loaded = '1';
                resolve();
            };
            script.onerror = function () {
                reject(new Error('Failed to load ' + src));
            };
            document.head.appendChild(script);
        });
    }

    async function activateSession(sessionId) {
        var clerk = getClerk();
        if (!clerk || !sessionId) {
            throw new Error('Could not activate session.');
        }
        // Do not pass redirectUrl — callers navigate after auth completes.
        await clerk.setActive({ session: sessionId });
        notify(getState());
    }

    async function initClerk() {
        refreshClerkConfig();
        var uiSrc = 'https://' + config.frontendApi + '/npm/@clerk/ui@1/dist/ui.browser.js';
        var clerkSrc = 'https://' + config.frontendApi + '/npm/@clerk/clerk-js@6/dist/clerk.browser.js';

        await loadScript(uiSrc);
        await loadScript(clerkSrc, {
            'data-clerk-publishable-key': config.publishableKey,
        });

        if (!window.Clerk) {
            throw new Error('Clerk global was not created after loading clerk-js.');
        }

        if (typeof window.Clerk === 'function' && typeof window.Clerk.load !== 'function') {
            window.Clerk = new window.Clerk(config.publishableKey);
        }

        var loadOptions = {
            signInUrl: config.signInUrl,
            signUpUrl: config.signUpUrl,
            afterSignInUrl: config.afterSignInUrl,
            afterSignUpUrl: config.afterSignUpUrl,
            // Use fallback (not force) so incomplete OAuth sign-ups can continue
            // instead of being hard-redirected home without an active session.
            signInFallbackRedirectUrl: config.afterSignInUrl || '/',
            signUpFallbackRedirectUrl: config.afterSignUpUrl || '/',
            // Block open redirects via ?redirect_url= to unknown hosts.
            allowedRedirectOrigins: config.allowedRedirectOrigins || [
                'https://usertypo.com',
                'https://www.usertypo.com',
            ],
        };

        if (window.__internal_ClerkUICtor) {
            loadOptions.ui = { ClerkUI: window.__internal_ClerkUICtor };
        }

        if (window.Clerk && typeof window.Clerk.load === 'function') {
            await window.Clerk.load(loadOptions);
        } else {
            throw new Error('Could not find a callable Clerk.load() after script load.');
        }

        if (window.Clerk && typeof window.Clerk.addListener === 'function') {
            window.Clerk.addListener(function () {
                // Clerk fires this on every token refresh. Only notify when the signed-in
                // user, their profile version or the session actually changed.
                var key = identityKey();
                if (key === lastIdentityKey) return;
                lastIdentityKey = key;
                notify(getState());
            });
        }

        var state = getState();
        lastIdentityKey = identityKey();
        notify(state);
        console.info(
            '[usertypo auth] Clerk ready. Signed in:',
            state.isSignedIn,
            state.user ? '(user id: ' + state.user.id + ')' : '',
            '| instance:', config.frontendApi
        );
        try {
            await consumeTicketFromUrl();
        } catch (e) {
            console.warn('[usertypo auth] ticket bootstrap failed', e);
        }
        return getState();
    }

    function markAuthWelcome(kind) {
        if (typeof window.usertypoSetAuthWelcome === 'function') {
            window.usertypoSetAuthWelcome(kind);
            return;
        }
        try {
            if (kind === 'new' || kind === 'back') {
                sessionStorage.setItem('usertypo_auth_welcome', kind);
                window.__usertypoPendingWelcome = kind;
            }
        } catch (e) { /* ignore */ }
    }

    function inferWelcomeKindFromUser(user) {
        try {
            if (!user || !user.createdAt) return 'back';
            var created = new Date(user.createdAt).getTime();
            if (!isFinite(created)) return 'back';
            if (Date.now() - created < 15 * 60 * 1000) return 'new';
        } catch (e) { /* ignore */ }
        return 'back';
    }

    async function signInWithPassword(identifier, password) {
        await readyPromise;
        var clerk = getClerk();
        if (!clerk || !clerk.client) {
            throw new Error('Clerk is not ready yet.');
        }

        pendingSignIn = null;
        pendingSignInFactor = null;

        var signIn = await clerk.client.signIn.create({
            identifier: identifier,
            password: password,
        });

        if (signIn.status === 'complete') {
            await activateSession(signIn.createdSessionId);
            markAuthWelcome('back');
            return { status: 'complete' };
        }

        // Device Trust: password sign-in on an unrecognized browser (new device,
        // incognito, guest) returns needs_client_trust and must be confirmed with
        // a one-time code. Accounts with MFA get needs_second_factor instead.
        if (signIn.status === 'needs_client_trust' || signIn.status === 'needs_second_factor') {
            var step = await startSignInSecondFactor(signIn);
            if (step) return step;
        }

        return {
            status: signIn.status,
            message: 'More verification is required for this account.',
        };
    }

    var SECOND_FACTOR_ORDER = ['email_code', 'phone_code', 'totp', 'backup_code'];

    function pickSecondFactor(signIn) {
        var factors = (signIn && signIn.supportedSecondFactors) || [];
        for (var i = 0; i < SECOND_FACTOR_ORDER.length; i += 1) {
            for (var j = 0; j < factors.length; j += 1) {
                if (factors[j] && factors[j].strategy === SECOND_FACTOR_ORDER[i]) {
                    return factors[j];
                }
            }
        }
        return null;
    }

    async function prepareSignInFactor(signIn, factor) {
        if (factor.strategy === 'email_code') {
            var emailParams = { strategy: 'email_code' };
            if (factor.emailAddressId) emailParams.emailAddressId = factor.emailAddressId;
            return (await signIn.prepareSecondFactor(emailParams)) || signIn;
        }
        if (factor.strategy === 'phone_code') {
            var phoneParams = { strategy: 'phone_code' };
            if (factor.phoneNumberId) phoneParams.phoneNumberId = factor.phoneNumberId;
            return (await signIn.prepareSecondFactor(phoneParams)) || signIn;
        }
        return signIn;
    }

    async function startSignInSecondFactor(signIn) {
        var factor = pickSecondFactor(signIn);
        if (!factor || typeof signIn.attemptSecondFactor !== 'function') return null;

        signIn = await prepareSignInFactor(signIn, factor);
        pendingSignIn = signIn;
        pendingSignInFactor = factor;
        return {
            status: 'needs_sign_in_code',
            strategy: factor.strategy,
            destination: factor.safeIdentifier || '',
            newDevice: signIn.status === 'needs_client_trust',
        };
    }

    async function verifySignInCode(code) {
        await readyPromise;
        if (!pendingSignIn || !pendingSignInFactor) {
            throw new Error('This sign-in expired. Enter your email and password again.');
        }

        var result = await pendingSignIn.attemptSecondFactor({
            strategy: pendingSignInFactor.strategy,
            code: String(code || '').trim(),
        });
        pendingSignIn = result || pendingSignIn;

        if (pendingSignIn.status === 'complete') {
            var sessionId = pendingSignIn.createdSessionId;
            pendingSignIn = null;
            pendingSignInFactor = null;
            await activateSession(sessionId);
            markAuthWelcome('back');
            return { status: 'complete' };
        }

        return {
            status: pendingSignIn.status,
            message: 'Verification is not complete yet.',
        };
    }

    async function resendSignInCode() {
        await readyPromise;
        if (!pendingSignIn || !pendingSignInFactor) {
            throw new Error('This sign-in expired. Enter your email and password again.');
        }
        pendingSignIn = await prepareSignInFactor(pendingSignIn, pendingSignInFactor);
        return { status: 'sent' };
    }

    function cancelSignInCode() {
        pendingSignIn = null;
        pendingSignInFactor = null;
    }

    async function signUpWithPassword(fields) {
        await readyPromise;
        var clerk = getClerk();
        if (!clerk || !clerk.client) {
            throw new Error('Clerk is not ready yet.');
        }

        setPendingDisplayUsername(fields.displayUsername || fields.username || '');

        var payload = {
            emailAddress: fields.email,
            password: fields.password,
        };

        var signUp = await clerk.client.signUp.create(payload);
        pendingSignUp = signUp;
        signUp = await fulfillClerkUsernameRequirement(signUp);
        pendingSignUp = signUp;

        if (signUp.status === 'complete') {
            await activateSession(signUp.createdSessionId);
            pendingSignUp = null;
            await applyDisplayUsername(getPendingDisplayUsername());
            markAuthWelcome('new');
            return { status: 'complete' };
        }

        if (signUp.status === 'missing_requirements') {
            await signUp.prepareEmailAddressVerification({ strategy: 'email_code' });
            return { status: 'needs_email_verification' };
        }

        return {
            status: signUp.status,
            message: 'Could not finish creating your account.',
        };
    }

    async function verifyEmailCode(code) {
        await readyPromise;
        if (!pendingSignUp) {
            throw new Error('No sign-up is waiting for verification.');
        }

        var result = await pendingSignUp.attemptEmailAddressVerification({ code: code });
        result = await fulfillClerkUsernameRequirement(result);
        pendingSignUp = result;
        if (result.status === 'complete') {
            await activateSession(result.createdSessionId);
            pendingSignUp = null;
            await applyDisplayUsername(getPendingDisplayUsername());
            markAuthWelcome('new');
            return { status: 'complete' };
        }

        return {
            status: result.status,
            message: 'Verification is not complete yet.',
        };
    }

    function generateInternalClerkUsername() {
        var suffix = String(Date.now()).slice(-7) + String(Math.floor(Math.random() * 1000));
        return sanitizeUsername('u' + suffix);
    }

    /** Clerk-only placeholder usernames (not public display names). */
    function isInternalClerkUsername(raw) {
        return /^u\d{8,10}$/i.test(String(raw || '').trim());
    }

    function getPendingDisplayUsername() {
        return String(pendingDisplayUsername || '').trim();
    }

    function setPendingDisplayUsername(raw) {
        pendingDisplayUsername = String(raw || '').trim();
        return pendingDisplayUsername;
    }

    /**
     * Persist the public display name to Supabase.
     * Retries briefly so a concurrent ensureMyProfile insert can finish first.
     */
    async function applyDisplayUsername(raw) {
        var name = normalizeDisplayName(raw || pendingDisplayUsername || '');
        if (!name || isInternalClerkUsername(name)) return false;
        setPendingDisplayUsername(name);

        if (!window.usertypoProfiles || typeof window.usertypoProfiles.setUsername !== 'function') {
            console.warn('[usertypo auth] profiles API missing; display name deferred');
            return false;
        }

        var lastErr = null;
        for (var attempt = 0; attempt < 8; attempt += 1) {
            try {
                await window.usertypoProfiles.setUsername(name);
                pendingDisplayUsername = '';
                return true;
            } catch (err) {
                lastErr = err;
                await new Promise(function (resolve) {
                    setTimeout(resolve, 60 + attempt * 40);
                });
            }
        }
        console.warn('[usertypo auth] display name save failed', lastErr);
        return false;
    }

    async function fulfillClerkUsernameRequirement(signUp) {
        if (!signUp || signUp.status === 'complete') return signUp;
        var missing = signUp.missingFields || [];
        if (missing.indexOf('username') === -1) return signUp;

        var attempts = 0;
        while (attempts < 12) {
            try {
                var updated = await signUp.update({ username: generateInternalClerkUsername() });
                if (!updated.missingFields || updated.missingFields.indexOf('username') === -1) {
                    return updated;
                }
                signUp = updated;
                attempts += 1;
            } catch (err) {
                if (isUsernameTakenError(err)) {
                    attempts += 1;
                    continue;
                }
                throw err;
            }
        }
        throw new Error('Could not finish creating your account.');
    }

    function sanitizeUsername(raw) {
        var base = String(raw || '')
            .toLowerCase()
            .replace(/\s+/g, '_')
            .replace(/[^a-z0-9_]/g, '')
            .replace(/_+/g, '_')
            .replace(/^_+/g, '')
            .slice(0, 20);
        while (base.length < 4) {
            base += String(Math.floor(Math.random() * 10));
        }
        return base.slice(0, 32);
    }

    /** Public display name: keep spaces and casing; only trim/clamp length. */
    function normalizeDisplayName(raw) {
        var name = String(raw || '')
            .replace(/[\u0000-\u001F\u007F]/g, '')
            .trim()
            .replace(/\s+/g, ' ');
        if (name.length > 32) name = name.slice(0, 32).trim();
        return name;
    }

    function emailFromSignUp(signUp) {
        if (!signUp) return '';
        if (signUp.emailAddress) return String(signUp.emailAddress);
        var list = signUp.emailAddresses;
        if (Array.isArray(list) && list.length) {
            var first = list[0];
            if (typeof first === 'string') return first;
            if (first && first.emailAddress) return String(first.emailAddress);
        }
        return '';
    }

    function nameFromExternalAccount(account) {
        if (!account || typeof account !== 'object') return '';
        if (account.fullName) return String(account.fullName).trim();
        if (account.label) return String(account.label).trim();
        if (account.name) return String(account.name).trim();
        var parts = [account.firstName, account.lastName, account.givenName, account.familyName]
            .map(function (part) { return part ? String(part).trim() : ''; })
            .filter(Boolean);
        if (parts.length) return parts.join(' ');
        if (account.username) return String(account.username).trim();
        return '';
    }

    function googleNameFromSignUp(signUp) {
        if (!signUp) return '';
        if (signUp.fullName) return String(signUp.fullName).trim();
        var parts = [signUp.firstName, signUp.lastName]
            .map(function (part) { return part ? String(part).trim() : ''; })
            .filter(Boolean);
        if (parts.length) return parts.join(' ');

        // OAuth profile sometimes lands on externalAccount / verifications only.
        var fromExternal = nameFromExternalAccount(signUp.externalAccount);
        if (fromExternal) return fromExternal;

        var verificationAccount = signUp.verifications
            && signUp.verifications.externalAccount
            && signUp.verifications.externalAccount.externalVerificationRedirectURL == null
            ? signUp.verifications.externalAccount
            : null;
        fromExternal = nameFromExternalAccount(verificationAccount);
        if (fromExternal) return fromExternal;

        if (Array.isArray(signUp.externalAccounts)) {
            for (var i = 0; i < signUp.externalAccounts.length; i += 1) {
                fromExternal = nameFromExternalAccount(signUp.externalAccounts[i]);
                if (fromExternal) return fromExternal;
            }
        }

        return '';
    }

    function emailLocalPartSuggestion(signUp) {
        var email = emailFromSignUp(signUp);
        var local = email ? email.split('@')[0] : '';
        if (!local) return '';
        return normalizeDisplayName(local.replace(/[._+-]+/g, ' '));
    }

    function isUsernameTakenError(err) {
        var code = '';
        var param = '';
        var message = '';
        if (err && err.errors && err.errors[0]) {
            code = String(err.errors[0].code || '').toLowerCase();
            message = String(err.errors[0].longMessage || err.errors[0].message || '');
            if (err.errors[0].meta) {
                param = String(err.errors[0].meta.paramName || err.errors[0].meta.name || '').toLowerCase();
            }
        }
        if (param === 'email_address' || param === 'email') return false;
        if (code === 'form_username_exists') return true;
        if (code === 'form_identifier_exists' && param === 'username') return true;
        return /username.*(already|taken|exists)|already (been )?taken|is taken/i.test(message);
    }

    function isIdentifierExistsError(err) {
        var code = '';
        var message = '';
        var longMessage = '';
        var param = '';
        if (err && err.code) {
            code = String(err.code || '').toLowerCase();
        }
        if (err && err.errors && err.errors[0]) {
            code = code || String(err.errors[0].code || '').toLowerCase();
            message = String(err.errors[0].message || '');
            longMessage = String(err.errors[0].longMessage || '');
            if (err.errors[0].meta) {
                param = String(err.errors[0].meta.paramName || err.errors[0].meta.name || '').toLowerCase();
            }
        }
        if (err && err.message) {
            message = message || String(err.message);
        }
        if (param === 'username') return false;
        if (code === 'email_already_exists') return true;
        if (param === 'email_address' || param === 'email') {
            return code === 'form_identifier_exists' || code === 'identifier_exists';
        }
        var text = (message + ' ' + longMessage).toLowerCase();
        return (
            code === 'form_identifier_exists'
            || code === 'identifier_exists'
            || /email.*(already|taken|exists)|account with this email already exists/i.test(text)
        );
    }

    var EMAIL_EXISTS_MESSAGE =
        'An account with this email already exists. Sign in with the method you used originally.';

    function emailExistsError() {
        var err = new Error(EMAIL_EXISTS_MESSAGE);
        err.code = 'email_already_exists';
        return err;
    }

    /**
     * True when Clerk already has a user for this email (password and/or OAuth).
     * Used to block OAuth from creating a second account for the same Gmail.
     */
    async function accountExistsForEmail(email) {
        var clerk = getClerk();
        var normalized = String(email || '').trim().toLowerCase();
        if (!clerk || !clerk.client || !clerk.client.signIn || !normalized) {
            return { exists: false };
        }

        try {
            var signIn = await clerk.client.signIn.create({ identifier: normalized });
            var factors = signIn && signIn.supportedFirstFactors
                ? signIn.supportedFirstFactors
                : [];
            var hasPassword = factors.some(function (f) {
                return f && (f.strategy === 'password' || f.strategy === 'email_code');
            });
            var hasGoogle = factors.some(function (f) {
                return f && f.strategy === 'oauth_google';
            });
            // Any successful identifier lookup means an account already exists.
            if (
                signIn
                && (
                    signIn.status === 'needs_first_factor'
                    || signIn.status === 'needs_second_factor'
                    || signIn.status === 'complete'
                    || factors.length > 0
                )
            ) {
                return { exists: true, hasPassword: hasPassword, hasGoogle: hasGoogle };
            }
            return { exists: false };
        } catch (err) {
            var code = '';
            if (err && err.errors && err.errors[0]) {
                code = String(err.errors[0].code || '').toLowerCase();
            }
            if (
                code === 'form_identifier_not_found'
                || code === 'identifier_not_found'
                || /couldn't find|could not find|not found/i.test(formatError(err))
            ) {
                return { exists: false };
            }
            // Unknown error — do not block OAuth completion on a flaky check.
            return { exists: false, uncertain: true };
        }
    }

    /**
     * Before finishing a Google OAuth *sign-up*, refuse if that email is
     * already registered via password (or another method). Existing duplicate
     * accounts are left alone; this only stops new ones.
     */
    async function assertOAuthEmailAvailable(signUp, emailOverride) {
        var email = emailOverride || emailFromSignUp(signUp);
        if (!email) return;
        var existing = await accountExistsForEmail(email);
        if (existing.exists) {
            throw emailExistsError();
        }
    }

    /**
     * Finish a pending Google OAuth sign-up.
     * Without preferredUsername: accept legal/name fields only, then return
     * needs_username_choice so the sign-up page can ask Google vs custom.
     * With preferredDisplayUsername: set a hidden unique Clerk username, save the
     * chosen name as the public display name in Supabase (duplicates allowed).
     */
    async function completePendingOAuthSignUp(preferredDisplayUsername) {
        var clerk = getClerk();
        var signUp = clerk && clerk.client && clerk.client.signUp;
        if (!signUp || !signUp.status) {
            return { status: 'none' };
        }

        if (typeof signUp.reload === 'function') {
            try {
                signUp = await signUp.reload();
            } catch (e) { /* keep current snapshot */ }
        }

        var googleName = googleNameFromSignUp(signUp);
        var emailSnapshot = emailFromSignUp(signUp);
        var firstNameSnapshot = signUp.firstName || '';
        var lastNameSnapshot = signUp.lastName || '';

        await assertOAuthEmailAvailable(signUp, emailSnapshot);

        signUp = clerk.client && clerk.client.signUp;
        if (!signUp || !signUp.status) {
            return { status: 'none' };
        }
        if (typeof signUp.reload === 'function') {
            try {
                signUp = await signUp.reload();
            } catch (e) { /* keep current */ }
        }

        googleName = googleNameFromSignUp(signUp) || googleName;
        firstNameSnapshot = signUp.firstName || firstNameSnapshot;
        lastNameSnapshot = signUp.lastName || lastNameSnapshot;

        if (preferredDisplayUsername) {
            setPendingDisplayUsername(normalizeDisplayName(preferredDisplayUsername));
        }

        if (signUp.status === 'complete' && signUp.createdSessionId) {
            await activateSession(signUp.createdSessionId);
            await applyDisplayUsername(preferredDisplayUsername || getPendingDisplayUsername());
            markAuthWelcome('new');
            return { status: 'complete' };
        }

        if (signUp.status !== 'missing_requirements') {
            return {
                status: signUp.status,
                missingFields: signUp.missingFields || [],
                googleDisplayName: googleName,
                googleUsername: googleName,
                hasGoogleName: !!googleName,
            };
        }

        // Only a caller-provided choice counts — never invent a name from sanitizeUsername('').
        // That helper pads empty strings to random 4-digit ids and skipped the chooser UI.
        var displaySeed = preferredDisplayUsername
            ? normalizeDisplayName(preferredDisplayUsername)
            : '';
        if (displaySeed) setPendingDisplayUsername(displaySeed);
        var attempts = 0;
        var maxAttempts = displaySeed ? 12 : 3;

        while (attempts < maxAttempts) {
            var missing = signUp.missingFields || [];
            if (!missing.length) break;

            var updates = {};
            if (missing.indexOf('legal_accepted') !== -1) {
                updates.legalAccepted = true;
            }
            if (missing.indexOf('first_name') !== -1) {
                updates.firstName = signUp.firstName || firstNameSnapshot || 'Player';
            }
            if (missing.indexOf('last_name') !== -1) {
                updates.lastName = signUp.lastName || lastNameSnapshot || 'User';
            }
            if (missing.indexOf('username') !== -1) {
                if (!displaySeed) {
                    return {
                        status: 'needs_username_choice',
                        missingFields: missing,
                        googleDisplayName: googleName,
                        googleUsername: googleName,
                        hasGoogleName: !!googleName,
                        suggestedUsername: emailLocalPartSuggestion(signUp)
                            || emailLocalPartSuggestion({ emailAddress: emailSnapshot }),
                    };
                }
                updates.username = generateInternalClerkUsername();
            }

            if (!Object.keys(updates).length) {
                if (missing.indexOf('username') !== -1 && !displaySeed) {
                    return {
                        status: 'needs_username_choice',
                        missingFields: missing,
                        googleDisplayName: googleName,
                        googleUsername: googleName,
                        hasGoogleName: !!googleName,
                        suggestedUsername: emailLocalPartSuggestion(signUp)
                            || emailLocalPartSuggestion({ emailAddress: emailSnapshot }),
                    };
                }
                return {
                    status: 'missing_requirements',
                    missingFields: missing,
                    googleDisplayName: googleName,
                    googleUsername: googleName,
                    hasGoogleName: !!googleName,
                };
            }

            try {
                signUp = await signUp.update(updates);
                if (signUp.status === 'complete' && signUp.createdSessionId) {
                    await activateSession(signUp.createdSessionId);
                    await applyDisplayUsername(displaySeed || getPendingDisplayUsername());
                    markAuthWelcome('new');
                    return { status: 'complete' };
                }
                attempts += 1;
            } catch (err) {
                if (updates.username && isUsernameTakenError(err)) {
                    attempts += 1;
                    continue;
                }
                if (isIdentifierExistsError(err)) {
                    throw emailExistsError();
                }
                throw err;
            }
        }

        if (signUp.status === 'complete' && signUp.createdSessionId) {
            await activateSession(signUp.createdSessionId);
            await applyDisplayUsername(displaySeed || getPendingDisplayUsername());
            markAuthWelcome('new');
            return { status: 'complete' };
        }

        var stillMissing = signUp.missingFields || [];
        if (stillMissing.indexOf('username') !== -1 && !displaySeed) {
            return {
                status: 'needs_username_choice',
                missingFields: stillMissing,
                googleDisplayName: googleName,
                googleUsername: googleName,
                hasGoogleName: !!googleName,
                suggestedUsername: emailLocalPartSuggestion(signUp)
                    || emailLocalPartSuggestion({ emailAddress: emailSnapshot }),
            };
        }

        return {
            status: 'missing_requirements',
            missingFields: stillMissing,
            googleDisplayName: googleName,
            googleUsername: googleName,
            hasGoogleName: !!googleName,
        };
    }

    async function startGoogleOAuth(mode) {
        await readyPromise;
        var clerk = getClerk();
        if (!clerk || !clerk.client) {
            throw new Error('Clerk is not ready yet.');
        }

        // Don't let a leftover email-signup pending name skip the Google chooser.
        pendingDisplayUsername = '';

        var callbackUrl = window.location.origin + (config.ssoCallbackUrl || '/sso-callback');
        var completeUrl = window.location.origin + (
            mode === 'signup'
                ? (config.afterSignUpUrl || config.afterSignInUrl || '/')
                : (config.afterSignInUrl || '/')
        );

        var params = {
            strategy: 'oauth_google',
            redirectUrl: callbackUrl,
            redirectUrlComplete: completeUrl,
        };

        if (mode === 'signup' && clerk.client.signUp
            && typeof clerk.client.signUp.authenticateWithRedirect === 'function') {
            await clerk.client.signUp.authenticateWithRedirect(params);
            return;
        }

        if (clerk.client.signIn && typeof clerk.client.signIn.authenticateWithRedirect === 'function') {
            await clerk.client.signIn.authenticateWithRedirect(params);
            return;
        }

        if (clerk.client.signIn && typeof clerk.client.signIn.create === 'function') {
            var signIn = await clerk.client.signIn.create({});
            if (signIn && typeof signIn.authenticateWithRedirect === 'function') {
                await signIn.authenticateWithRedirect(params);
                return;
            }
        }

        throw new Error(
            'Google sign-in could not start. Enable Google in Clerk and set Paths to your app URLs.'
        );
    }

    async function signInWithGoogle() {
        return startGoogleOAuth('signin');
    }

    async function signUpWithGoogle() {
        return startGoogleOAuth('signup');
    }

    async function handleSsoCallback() {
        await readyPromise;
        var clerk = getClerk();
        if (!clerk || typeof clerk.handleRedirectCallback !== 'function') {
            throw new Error('Clerk redirect handler is not available.');
        }

        var homePath = config.afterSignInUrl || '/';
        var continuePath = config.ssoCallbackUrl || '/sso-callback';
        var signInPath = config.signInUrl || '/signin';

        // Swallow Clerk's navigate callback — we decide where to go after the
        // pending OAuth sign-up is fully completed (username / legal, etc.).
        await clerk.handleRedirectCallback({
            signInUrl: window.location.origin + signInPath,
            signUpUrl: window.location.origin + (config.signUpUrl || '/signin'),
            afterSignInUrl: homePath,
            afterSignUpUrl: homePath,
            signInFallbackRedirectUrl: homePath,
            signUpFallbackRedirectUrl: homePath,
            continueSignUpUrl: continuePath,
            transferable: true,
        }, function () { /* handled below */ });

        notify(getState());
        if (getState().isSignedIn) {
            markAuthWelcome(inferWelcomeKindFromUser(getState().user));
            return { status: 'complete', redirectTo: homePath };
        }

        // Do not call assertOAuthEmailAvailable here — SignIn.create can wipe
        // pending SignUp profile fields (Google display name). Completion handles
        // the duplicate-email check after snapshotting the Google name.

        var finished;
        try {
            finished = await completePendingOAuthSignUp();
        } catch (err) {
            if (isIdentifierExistsError(err) || (err && err.code === 'email_already_exists')) {
                return {
                    status: 'email_exists',
                    message: EMAIL_EXISTS_MESSAGE,
                    redirectTo: signInPath,
                };
            }
            throw err;
        }
        notify(getState());

        if (finished.status === 'complete' || getState().isSignedIn) {
            markAuthWelcome(
                finished.status === 'complete' ? 'new' : inferWelcomeKindFromUser(getState().user)
            );
            return { status: 'complete', redirectTo: homePath };
        }

        var missing = finished.missingFields || [];
        if (
            finished.status === 'needs_username_choice'
            || (
                (finished.status === 'needs_username' || finished.status === 'missing_requirements')
                && missing.indexOf('username') !== -1
            )
        ) {
            return {
                status: 'needs_username_choice',
                missingFields: missing,
                googleDisplayName: finished.googleDisplayName || '',
                googleUsername: finished.googleUsername || finished.googleDisplayName || '',
                hasGoogleName: !!finished.hasGoogleName,
                suggestedUsername: finished.suggestedUsername || '',
                redirectTo: (config.signUpUrl || signInPath) + '?oauth=username',
            };
        }

        throw new Error('Google sign-in did not complete. Please try again from the sign-in page.');
    }

    async function finishOAuthUsername(username) {
        await readyPromise;
        var name = normalizeDisplayName(username);
        if (name.length < 4) {
            throw new Error('Display name must be at least 4 characters.');
        }
        setPendingDisplayUsername(name);
        var finished = await completePendingOAuthSignUp(name);
        notify(getState());
        if (finished.status === 'complete' || getState().isSignedIn) {
            // Session may already be active from completePendingOAuthSignUp; make sure
            // the chosen display name won over any concurrent placeholder profile sync.
            await applyDisplayUsername(name);
            markAuthWelcome('new');
            return { status: 'complete', redirectTo: config.afterSignInUrl || '/' };
        }
        throw new Error('Could not finish creating your account. Try a different display name.');
    }

    async function signOut(options) {
        await readyPromise;
        var clerk = getClerk();
        if (!clerk) return;
        // Allow callers (e.g. impersonation) to clear the session without navigating away.
        if (options && Object.prototype.hasOwnProperty.call(options, 'redirectUrl')) {
            await clerk.signOut({ redirectUrl: options.redirectUrl });
        } else {
            await clerk.signOut();
        }
        notify(getState());
    }

    /**
     * Consume Clerk actor / sign-in tickets from the URL (__clerk_ticket)
     * or a pending ticket stored before navigating to Clerk's accept URL.
     */
    async function consumeTicketFromUrl() {
        var clerk = getClerk();
        if (!clerk || !clerk.client || !clerk.client.signIn) return false;

        var params;
        try {
            params = new URLSearchParams(window.location.search || '');
        } catch (e) {
            params = new URLSearchParams();
        }

        var ticket = params.get('__clerk_ticket');
        if (!ticket) {
            try {
                var pendingAt = Number(sessionStorage.getItem('usertypo_pending_actor_at') || 0);
                // Only accept a pending ticket for a few minutes.
                if (pendingAt && Date.now() - pendingAt < 10 * 60 * 1000) {
                    ticket = sessionStorage.getItem('usertypo_pending_actor_ticket') || '';
                }
            } catch (e) {
                ticket = '';
            }
        }
        if (!ticket) return false;

        // Already signed in with an active session — don't burn the ticket.
        if (clerk.session && clerk.user && !params.get('__clerk_ticket')) {
            try {
                sessionStorage.removeItem('usertypo_pending_actor_ticket');
                sessionStorage.removeItem('usertypo_pending_actor_at');
            } catch (e) { /* ignore */ }
            return false;
        }

        try {
            if (clerk.session) {
                // Callback form skips navigate; redirectUrl:null still hits afterSignOutUrl.
                try {
                    if (typeof clerk.session.end === 'function') {
                        await clerk.session.end();
                    } else {
                        await clerk.signOut(function () { /* stay */ });
                    }
                } catch (e) {
                    try { await clerk.signOut(function () { /* stay */ }); } catch (e2) { /* ignore */ }
                }
                await new Promise(function (resolve) { setTimeout(resolve, 250); });
            }
            var signIn = await clerk.client.signIn.create({
                strategy: 'ticket',
                ticket: ticket,
            });
            if (!signIn || !signIn.createdSessionId) {
                throw new Error('ticket_sign_in_failed');
            }
            await activateSession(signIn.createdSessionId);
            try {
                sessionStorage.removeItem('usertypo_pending_actor_ticket');
                sessionStorage.removeItem('usertypo_pending_actor_at');
            } catch (e) { /* ignore */ }
        } catch (err) {
            console.warn('[usertypo auth] ticket consume failed', err);
            return false;
        }

        // Strip ticket params so a refresh does not re-consume.
        try {
            params.delete('__clerk_ticket');
            params.delete('__clerk_status');
            var next = window.location.pathname + (params.toString() ? '?' + params.toString() : '') + (window.location.hash || '');
            window.history.replaceState({}, '', next);
        } catch (e) { /* ignore */ }

        // Land on home after ticket accept (often arrives via /signin).
        try {
            var path = String(window.location.pathname || '');
            if (path === '/signin' || path === '/sign-in' || path.indexOf('/signin') === 0 || path === '/admin') {
                if (typeof window.navigateTo === 'function') window.navigateTo('/');
                else window.location.assign('/');
            }
        } catch (e) { /* ignore */ }
        return true;
    }

    function isReverificationError(err) {
        if (!err) return false;
        var code = '';
        var longMessage = '';
        if (err.errors && err.errors.length) {
            code = String(err.errors[0].code || '');
            longMessage = String(err.errors[0].longMessage || err.errors[0].message || '');
        }
        var message = String(err.message || '');
        return (
            code === 'session_reverification_required'
            || code === 'reverification_required'
            || /reverification/i.test(code)
            || /additional verification/i.test(message)
            || /additional verification/i.test(longMessage)
        );
    }

    /**
     * Clerk requires recent credential proof for sensitive actions
     * (username change, email/password, account delete).
     * Opens Clerk's verification modal when the current session is stale.
     * Google-only accounts can re-verify with Google (password not required).
     * @param {'first_factor'|'second_factor'|'multi_factor'} [level]
     */
    async function ensureReverified(level) {
        await readyPromise;
        var clerk = getClerk();
        var session = clerk && clerk.session;
        if (!clerk || !session) {
            throw new Error('guest');
        }

        var verificationLevel = level || 'first_factor';
        var authCheck = {
            reverification: (verificationLevel === 'second_factor' || verificationLevel === 'multi_factor')
                ? 'strict_mfa'
                : 'strict',
        };

        if (typeof session.checkAuthorization === 'function') {
            try {
                if (session.checkAuthorization(authCheck)) {
                    return true;
                }
            } catch (e) { /* fall through to modal */ }
        }

        var ages = session.factorVerificationAge;
        if (
            Array.isArray(ages)
            && typeof ages[0] === 'number'
            && ages[0] >= 0
            && ages[0] < 10
            && verificationLevel === 'first_factor'
        ) {
            return true;
        }

        var openModal = null;
        if (typeof clerk.__internal_openReverification === 'function') {
            openModal = clerk.__internal_openReverification.bind(clerk);
        } else if (typeof clerk.__experimental_openUserVerification === 'function') {
            openModal = clerk.__experimental_openUserVerification.bind(clerk);
        } else if (clerk.session && typeof clerk.session.startVerification === 'function') {
            // Fallback for newer Clerk builds that expose session.startVerification.
            openModal = function (opts) {
                return clerk.session.startVerification({
                    level: opts && opts.level,
                }).then(function () {
                    if (opts && typeof opts.afterVerification === 'function') opts.afterVerification();
                }, function () {
                    if (opts && typeof opts.afterVerificationCancelled === 'function') {
                        opts.afterVerificationCancelled();
                    }
                });
            };
        }

        if (!openModal) {
            throw new Error('session_reverification_required');
        }

        return new Promise(function (resolve, reject) {
            var settled = false;
            var result = openModal({
                level: verificationLevel,
                afterVerification: function () {
                    if (settled) return;
                    settled = true;
                    notify(getState());
                    resolve(true);
                },
                afterVerificationCancelled: function () {
                    if (settled) return;
                    settled = true;
                    reject(new Error('verification_cancelled'));
                },
            });
            // Some Clerk builds return a Promise instead of using callbacks.
            if (result && typeof result.then === 'function') {
                result.then(function () {
                    if (settled) return;
                    settled = true;
                    notify(getState());
                    resolve(true);
                }, function () {
                    if (settled) return;
                    settled = true;
                    reject(new Error('verification_cancelled'));
                });
            }
        });
    }

    readyPromise = initClerk().catch(function (err) {
        // Avoid console.error noise in Lighthouse Best Practices; failure is still thrown to callers.
        if (typeof console !== 'undefined' && console.warn) {
            console.warn('[usertypo auth] Failed to start Clerk:', err && err.message ? err.message : err);
        }
        throw err;
    });

    window.usertypoAuth = {
        ready: function () {
            return readyPromise;
        },
        getState: getState,
        onChange: function (fn) {
            if (typeof fn !== 'function') return function () {};
            listeners.push(fn);
            var state = getState();
            if (state.isLoaded) {
                try { fn(state); } catch (e) { /* ignore */ }
            }
            return function unsubscribe() {
                listeners = listeners.filter(function (x) { return x !== fn; });
            };
        },
        formatError: formatError,
        isReverificationError: isReverificationError,
        ensureReverified: ensureReverified,
        signInWithPassword: signInWithPassword,
        verifySignInCode: verifySignInCode,
        resendSignInCode: resendSignInCode,
        cancelSignInCode: cancelSignInCode,
        signUpWithPassword: signUpWithPassword,
        verifyEmailCode: verifyEmailCode,
        signInWithGoogle: signInWithGoogle,
        signUpWithGoogle: signUpWithGoogle,
        handleSsoCallback: handleSsoCallback,
        finishOAuthUsername: finishOAuthUsername,
        getPendingDisplayUsername: getPendingDisplayUsername,
        isInternalClerkUsername: isInternalClerkUsername,
        normalizeDisplayName: normalizeDisplayName,
        signOut: signOut,
    };
})();
