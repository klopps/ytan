/**
 * Login/logout UI and the auth token lifecycle (JWT via Ytan.setToken()).
 */

function userInitials() {
    if (user.firstname && user.lastname) {
        return (user.firstname[0] + user.lastname[0]).toUpperCase();
    }
    if (user.username) {
        return user.username.slice(0, 2).toUpperCase();
    }
    return '?';
}

function showUserWindow() {
    if (user.id === null) {
        document.getElementById('userWindow').innerHTML =
            '<div class="nav-field">' +
                '<label for="userLoginUsername">' + t('user.login.username_label') + '</label>' +
                '<input id="userLoginUsername" type="text" placeholder="' + t('user.login.username_placeholder') + '" autocomplete="username" title="' + t('user.login.username_title') + '" data-on-keypress="focusOnEnter(event, \'userLoginPassword\');">' +
            '</div>' +
            '<div class="nav-field">' +
                '<label for="userLoginPassword">' + t('user.login.password_label') + '</label>' +
                '<div class="password-input-wrapper">' +
                    '<input id="userLoginPassword" type="password" placeholder="' + t('user.login.password_placeholder') + '" autocomplete="current-password" data-on-keypress="clickOnEnter(event, \'userLoginBtn\');">' +
                    passwordToggleButtonHtml('userLoginPassword') +
                '</div>' +
            '</div>' +
            '<button id="userLoginBtn" class="nav-btn-primary" type="button" data-on-click="loginUser()"><i class="material-icons-round">login</i>&nbsp;' + t('user.login.button') + '</button>' +
            '<span class="nav-link-small" data-on-click="goToForgotPassword();">' + t('user.login.forgot_password') + '</span>'
        ;
    } else {
        var pendingEmailNotice = user.pending_email
            ? '<div class="nav-form-message" style="color: var(--color-warning);">' + t('user.pending_email_notice', { email: escapeHTML(user.pending_email) }) + ' <span class="nav-link-small" data-on-click="cancelPendingEmailChange();">' + t('common.cancel') + '</span></div>'
            : '';
        if (user.pending_account_deletion_expires_at) {
            pendingEmailNotice += '<div class="nav-form-message" style="color: var(--color-danger);">' +
                t('account_deletion.pending_notice', { time: accountDeletionTime(user.pending_account_deletion_expires_at) }) +
                ' <span class="nav-link-small" data-on-click="cancelAccountDeletion();">' + t('account_deletion.cancel_button') + '</span></div>';
        }

        document.getElementById('userWindow').innerHTML =
            '<div class="nav-account-head">' +
                '<div class="nav-avatar">' + escapeHTML(userInitials()) + '</div>' +
                '<div>' +
                    '<div class="nav-account-name">' + escapeHTML(user.firstname && user.lastname ? user.firstname + ' ' + user.lastname : user.username) + '</div>' +
                    '<div class="nav-account-email">' + escapeHTML(user.email) + '</div>' +
                '</div>' +
            '</div>' +
            pendingEmailNotice +
            '<ul class="nav-menu-list">' +
                profileSubRowHtml('userEditProfileBtn', 'showEditProfileForm();', 'edit', t('user.edit_profile_button')) +
                profileSubRowHtml('userChangePasswordBtn', 'showChangePasswordForm();', 'lock', t('user.change_password_button')) +
                profileSubRowHtml('userDefaultSpeedBtn', 'showDefaultSpeedForm();', 'speed', t('user.default_speed_button')) +
                profileSubRowHtml('userAutorouteBtn', 'showAutorouteForm();', 'alt_route', t('user.autoroute_button')) +
                profileSubRowHtml('userEtmalBtn', 'showEtmalForm();', 'straighten', t('user.etmal_button')) +
                (typeof canRouteCheck === 'function' && canRouteCheck()
                    ? profileSubRowHtml('userPaddleLevelBtn', 'showPaddleLevelForm();', 'rowing', t('user.paddle_level_button')) : '') +
                profileSubRowHtml('userWatchBtn', 'showWatchSection();', 'watch', t('watch.title')) +
                // admins: switches the landing examples tool's toolbar button on (landing-example.js, per device)
                (user.is_admin
                    ? '<li><label class="nav-toggle-row"><i class="material-icons-round nav-menu-row-icon">flag</i><span class="nav-toggle-text">' + t('landing_example.profile_toggle') + '</span>' +
                      '<input type="checkbox" id="landingExampleToggle" class="nav-switch-input" data-on-change="toggleLandingExampleTool(this.checked);"' + (settings.landingExampleTool === true ? ' checked' : '') + '>' +
                      '<span class="nav-switch-track"><span class="nav-switch-thumb"></span></span></label></li>' : '') +
                profileSubRowHtml('userDeleteAccountBtn', 'showAccountDeletion();', 'delete_forever', t('account_deletion.button')) +
            '</ul>' +
            '<button id="userLogoutBtn" class="nav-btn-secondary nav-btn-danger" type="button" data-on-click="logoutUser()"><i class="material-icons-round">logout</i>&nbsp;' + t('user.logout_button') + '</button>' +
            '<button id="userLogoutAllBtn" class="nav-btn-secondary" type="button" data-on-click="logoutEverywhere()"><i class="material-icons-round">devices</i>&nbsp;' + t('user.logout_all_button') + '</button>'
        ;
    }
    document.getElementById('userWindow').insertAdjacentHTML('beforeend', navCancelButtonHtml());

    if (navMenuStack[navMenuStack.length - 1] !== 'profile') {
        navMenuGoTo('profile');
    }
}

/**
 * A row of the profile menu that opens one of its submenus (the
 * "profile-sub" screen) - same look as the drawer's own rows.
 */
function profileSubRowHtml(id, onclick, icon, label) {
    return '<li><button id="' + id + '" type="button" class="nav-menu-row" data-on-click="' + onclick + '">' +
        '<i class="material-icons-round nav-menu-row-icon">' + icon + '</i>' +
        '<span class="nav-menu-row-labels">' + label + '</span>' +
        '<i class="material-icons-round nav-menu-row-chevron">chevron_right</i></button></li>';
}

/**
 * Leaves the current drawer screen like its back arrow does - every
 * profile screen ends with one, the bottom-of-the-screen alternative to
 * the arrow at the top.
 */
function navCancelButtonHtml() {
    return '<button type="button" class="nav-btn-secondary nav-cancel-btn" data-on-click="navMenuBack();">' + t('common.cancel') + '</button>';
}

/**
 * Shows `html` in the profile submenu under `title`, sliding it in from the
 * right unless it is already showing (a form re-rendering itself, e.g.
 * the Garmin section after creating a key).
 */
function openProfileSub(title, html) {
    document.getElementById('profileSubTitle').textContent = title;
    document.getElementById('userWindowSub').innerHTML = html;
    if (navMenuStack[navMenuStack.length - 1] !== 'profile-sub') {
        navMenuGoTo('profile-sub');
    }
}

function clickOnEnter(event, elementId) {
    if (event.keyCode === 13) {
        document.getElementById(elementId).click();
    }
}

function focusOnEnter(event, elementId) {
    if (event.keyCode === 13) {
        document.getElementById(elementId).focus();
    }
}

function closeUserWindow() {
    navMenuBack();
}

/**
 * "Forgot password?" leaves the SPA for the standalone /forgot-password
 * page (a real navigation, not an in-page panel) since it's a
 * pre-authentication flow that ends in the emailed /set-password link
 * also being a standalone page - keeping both steps consistent.
 */
function goToForgotPassword() {
    window.location.href = window.YTAN_API_BASE.replace(/\/api\/v1$/, '') + '/forgot-password';
}

/**
 * Self-service password change for an already logged-in user - separate
 * from the "Forgot password?" flow, which requires no active session but
 * does require access to the account's email inbox.
 */
function showChangePasswordForm() {
    openProfileSub(t('user.change_password_button'),
        '<div class="nav-field"><label for="userChangePasswordCurrent">' + t('user.current_password_label') + '</label><div class="password-input-wrapper"><input id="userChangePasswordCurrent" type="password" autocomplete="current-password">' + passwordToggleButtonHtml('userChangePasswordCurrent') + '</div></div>' +
        '<div class="nav-field"><label for="userChangePasswordNew">' + t('user.new_password_label') + '</label><div class="password-input-wrapper"><input id="userChangePasswordNew" type="password" autocomplete="new-password">' + passwordToggleButtonHtml('userChangePasswordNew') + '</div></div>' +
        '<div class="nav-field"><label for="userChangePasswordConfirm">' + t('user.confirm_new_password_label') + '</label><div class="password-input-wrapper"><input id="userChangePasswordConfirm" type="password" autocomplete="new-password">' + passwordToggleButtonHtml('userChangePasswordConfirm') + '</div></div>' +
        '<div class="nav-form-message" id="userChangePasswordMessage"></div>' +
        '<button id="userChangePasswordSaveBtn" class="nav-btn-primary" type="button" data-on-click="submitChangePassword();"><i class="material-icons-round">check</i>&nbsp;' + t('user.save_password_button') + '</button>' +
        navCancelButtonHtml()
    );
}

function submitChangePassword() {
    var current = document.getElementById('userChangePasswordCurrent').value;
    var newPassword = document.getElementById('userChangePasswordNew').value;
    var confirmPassword = document.getElementById('userChangePasswordConfirm').value;
    var message = document.getElementById('userChangePasswordMessage');

    if (newPassword !== confirmPassword) {
        message.style.color = 'var(--color-danger)';
        message.textContent = t('common.password_mismatch');
        return;
    }

    document.getElementById('userChangePasswordSaveBtn').disabled = true;

    Ytan.put('/auth/password', { current_password: current, new_password: newPassword }).then(answer => {
        // The server signed out every session - this one continues with
        // the fresh token it sent back.
        if (answer && answer.token) {
            Ytan.setToken(answer.token);
        }
        message.style.color = 'var(--color-success)';
        message.textContent = t('user.password_changed_success');
        document.getElementById('userChangePasswordCurrent').value = '';
        document.getElementById('userChangePasswordNew').value = '';
        document.getElementById('userChangePasswordConfirm').value = '';
        document.getElementById('userChangePasswordSaveBtn').disabled = false;
    }).catch(err => {
        message.style.color = 'var(--color-danger)';
        message.textContent = apiErrorMessage(err);
        document.getElementById('userChangePasswordSaveBtn').disabled = false;
    });
}

/**
 * The user's usual paddling speed (stored in km/h, shown in the unit chosen
 * in the app): the Garmin watch's ETA starts from it until it has measured
 * speeds of its own. Empty or 0 = not set. Not password-gated like the
 * profile edit, since it is a preference.
 */
const KMH_PER_KNOT = 1.852;

function showDefaultSpeedForm() {
    var title = t('user.default_speed_button');
    var knots = settings.unit === NAUTICAL;
    openProfileSub(title, '<div class="nav-form-message">' + t('watch.loading') + '</div>' + navCancelButtonHtml());

    Ytan.get('/auth/default-speed').then(answer => {
        var kmh = answer.data.default_speed_kmh;
        var shown = kmh === null ? '' : (knots ? kmh / KMH_PER_KNOT : kmh).toFixed(1);
        openProfileSub(title,
            '<div class="nav-field"><label for="userDefaultSpeed">' + t('user.default_speed_label', { unit: knots ? 'kn' : 'km/h' }) + '</label>' +
            '<input id="userDefaultSpeed" type="number" inputmode="decimal" min="0" step="0.1" value="' + shown + '"></div>' +
            '<div class="nav-form-message">' + t('user.default_speed_hint') + '</div>' +
            (typeof canRouteCheck === 'function' && canRouteCheck()
                ? '<div class="nav-form-message">' + t('user.default_speed_hint_route_check') + '</div>' : '') +
            '<button id="userDefaultSpeedSaveBtn" class="nav-btn-primary" type="button" data-on-click="submitDefaultSpeed();"><i class="material-icons-round">check</i>&nbsp;' + t('common.save') + '</button>' +
            navCancelButtonHtml());
    }).catch(err => {
        openProfileSub(title, '<div class="nav-form-message">' + apiErrorMessage(err) + '</div>' + navCancelButtonHtml());
    });
}

function submitDefaultSpeed() {
    var value = parseFloat(document.getElementById('userDefaultSpeed').value);
    var kmh = isNaN(value) ? null : (settings.unit === NAUTICAL ? value * KMH_PER_KNOT : value);

    Ytan.put('/auth/default-speed', { default_speed_kmh: kmh }).then(answer => {
        showToast(t(answer.data.default_speed_kmh === null ? 'user.default_speed_cleared' : 'user.default_speed_saved'), 'success');
        // The watch's ETA uses it (watch.js) - let it fetch the new value now.
        wakeWatch();
        showDefaultSpeedForm();
    }).catch(err => {
        showToast(apiErrorMessage(err), 'error');
    });
}

/**
 * Autorouting preferences (GET/PUT /auth/autoroute): the minimum distance to
 * the shore the route dialog starts with (empty = the admin's default) and
 * whether the distance rule is on. The route dialog saves them too.
 */
function showAutorouteForm() {
    var title = t('user.autoroute_button');
    openProfileSub(title, '<div class="nav-form-message">' + t('watch.loading') + '</div>' + navCancelButtonHtml());

    Ytan.get('/auth/autoroute').then(answer => {
        var prefs = answer.data;
        openProfileSub(title,
            '<div class="nav-field"><input id="userAutorouteEnabled" type="checkbox"' + (prefs.enabled ? ' checked' : '') + '>' +
            '<label for="userAutorouteEnabled">' + t('user.autoroute_enabled') + '</label></div>' +
            '<div class="nav-field"><label for="userAutorouteShore">' + t('user.autoroute_label') + '</label>' +
            '<input id="userAutorouteShore" type="number" inputmode="numeric" min="0" max="2000" step="10" value="' + (prefs.custom ? prefs.shore_m : '') + '" placeholder="' + prefs.default_m + '"></div>' +
            '<div class="nav-field"><label for="userAutorouteShoreMax">' + t('user.autoroute_max_label') + '</label>' +
            '<input id="userAutorouteShoreMax" type="number" inputmode="numeric" min="0" max="5000" step="50" value="' + (prefs.max_custom ? prefs.max_m : '') + '" placeholder="' + prefs.default_max_m + '"></div>' +
            '<div class="nav-form-message">' + t('user.autoroute_hint', { default: prefs.default_m }) + '</div>' +
            '<button id="userAutorouteSaveBtn" class="nav-btn-primary" type="button" data-on-click="submitAutorouteForm();"><i class="material-icons-round">check</i>&nbsp;' + t('common.save') + '</button>' +
            navCancelButtonHtml());
    }).catch(err => {
        openProfileSub(title, '<div class="nav-form-message">' + apiErrorMessage(err) + '</div>' + navCancelButtonHtml());
    });
}

function submitAutorouteForm() {
    var value = parseInt(document.getElementById('userAutorouteShore').value, 10);
    var maxValue = parseInt(document.getElementById('userAutorouteShoreMax').value, 10);
    var body = { shore_m: isNaN(value) ? null : value, max_m: isNaN(maxValue) ? null : maxValue, enabled: document.getElementById('userAutorouteEnabled').checked };

    Ytan.put('/auth/autoroute', body).then(() => {
        showToast(t('user.autoroute_saved'), 'success');
        showAutorouteForm();
    }).catch(err => {
        showToast(apiErrorMessage(err), 'error');
    });
}

/**
 * Etmal (GET/PUT /auth/etmal): the distance paddled per day on a tour, for the
 * reach lines of the map context menu (etmal.js). Always a valid number - a new
 * user starts with the admin's default, there is no "empty".
 */
function showEtmalForm() {
    var title = t('user.etmal_button');
    openProfileSub(title, '<div class="nav-form-message">' + t('watch.loading') + '</div>' + navCancelButtonHtml());

    Ytan.get('/auth/etmal').then(answer => {
        var etmal = answer.data;
        openProfileSub(title,
            '<div class="nav-field"><label for="userEtmal">' + t('user.etmal_label') + '</label>' +
            '<input id="userEtmal" type="number" inputmode="numeric" required min="' + etmal.min_km + '" max="' + etmal.max_km + '" step="1" value="' + etmal.etmal_km + '"' +
            ' data-on-input="validateEtmalForm();" data-min="' + etmal.min_km + '" data-max="' + etmal.max_km + '"></div>' +
            '<div id="userEtmalError" class="nav-form-message" hidden>' + t('error.etmal.invalid') + '</div>' +
            '<div class="nav-form-message">' + t('user.etmal_hint') + '</div>' +
            '<button id="userEtmalSaveBtn" class="nav-btn-primary" type="button" data-on-click="submitEtmalForm();"><i class="material-icons-round">check</i>&nbsp;' + t('common.save') + '</button>' +
            navCancelButtonHtml());
    }).catch(err => {
        openProfileSub(title, '<div class="nav-form-message">' + apiErrorMessage(err) + '</div>' + navCancelButtonHtml());
    });
}

/** Whole kilometres within the allowed range only; the save button is off otherwise. */
function validateEtmalForm() {
    var input = document.getElementById('userEtmal');
    var raw = input.value.trim();
    var value = Number(raw);
    var valid = raw !== '' && Number.isInteger(value) && value >= Number(input.dataset.min) && value <= Number(input.dataset.max);
    input.classList.toggle('inputError', !valid);
    document.getElementById('userEtmalError').hidden = valid;
    document.getElementById('userEtmalSaveBtn').disabled = !valid;
    return valid;
}

function submitEtmalForm() {
    if (!validateEtmalForm()) {
        return;
    }
    Ytan.put('/auth/etmal', { etmal_km: Number(document.getElementById('userEtmal').value) }).then(() => {
        showToast(t('user.etmal_saved'), 'success');
        showEtmalForm();
    }).catch(err => {
        showToast(apiErrorMessage(err), 'error');
    });
}

/**
 * The Routencheck's experience level (beginner / experienced / expert = a
 * factor on the thresholds), the same value the chips in the Routencheck
 * sheet change (PUT /auth/paddle-level). Saved on tap.
 */
const PADDLE_LEVELS = ['beginner', 'experienced', 'expert'];

function showPaddleLevelForm() {
    var title = t('user.paddle_level_button');
    openProfileSub(title, '<div class="nav-form-message">' + t('watch.loading') + '</div>' + navCancelButtonHtml());

    Ytan.get('/auth/paddle-level').then(answer => {
        var current = answer.data.paddle_level;
        var options = PADDLE_LEVELS.map(function (level) {
            return '<input type="radio" id="userPaddleLevel-' + level + '" name="userPaddleLevel" value="' + level + '"' +
                (level === current ? ' checked' : '') + ' data-on-change="submitPaddleLevel(this.value);">' +
                '<label for="userPaddleLevel-' + level + '">' + routeCheckLevelLabel(level) + '</label>';
        }).join('');
        openProfileSub(title,
            '<p class="nav-field-label">' + t('user.paddle_level_label') + '</p>' +
            '<div class="nav-segmented">' + options + '</div>' +
            '<div class="nav-form-message">' + t('user.paddle_level_hint') + '</div>' +
            navCancelButtonHtml());
    }).catch(err => {
        openProfileSub(title, '<div class="nav-form-message">' + apiErrorMessage(err) + '</div>' + navCancelButtonHtml());
    });
}

function submitPaddleLevel(level) {
    if (PADDLE_LEVELS.indexOf(level) === -1) {
        return;
    }
    Ytan.put('/auth/paddle-level', { paddle_level: level }).then(() => {
        showToast(t('user.paddle_level_saved'), 'success');
    }).catch(err => {
        showToast(apiErrorMessage(err), 'error');
        showPaddleLevelForm();
    });
}

/**
 * Self-service edit of firstname/lastname/email - requires the current
 * password, same as showChangePasswordForm(), since email doubles as the
 * account's recovery address. firstname/lastname take effect immediately;
 * a changed email only takes effect once the confirmation link mailed to
 * the new address is clicked (see AuthService::updateProfile()).
 */
function showEditProfileForm() {
    openProfileSub(t('user.edit_profile_button'),
        '<div class="nav-field"><label for="userEditProfileFirstname">' + t('user.firstname_label') + '</label><input id="userEditProfileFirstname" type="text" value="' + escapeHTML(user.firstname) + '"></div>' +
        '<div class="nav-field"><label for="userEditProfileLastname">' + t('user.lastname_label') + '</label><input id="userEditProfileLastname" type="text" value="' + escapeHTML(user.lastname) + '"></div>' +
        '<div class="nav-field"><label for="userEditProfileEmail">' + t('user.email_label') + '</label><input id="userEditProfileEmail" type="email" value="' + escapeHTML(user.email) + '"></div>' +
        '<div class="nav-field"><label for="userEditProfileCurrentPassword">' + t('user.current_password_label') + '</label><div class="password-input-wrapper"><input id="userEditProfileCurrentPassword" type="password" autocomplete="current-password">' + passwordToggleButtonHtml('userEditProfileCurrentPassword') + '</div></div>' +
        '<div class="nav-form-message" id="userEditProfileMessage"></div>' +
        '<button id="userEditProfileSaveBtn" class="nav-btn-primary" type="button" data-on-click="submitEditProfile();"><i class="material-icons-round">check</i>&nbsp;' + t('user.save_profile_button') + '</button>' +
        navCancelButtonHtml()
    );
}

function submitEditProfile() {
    var firstname = document.getElementById('userEditProfileFirstname').value.trim();
    var lastname = document.getElementById('userEditProfileLastname').value.trim();
    var email = document.getElementById('userEditProfileEmail').value.trim();
    var currentPassword = document.getElementById('userEditProfileCurrentPassword').value;
    var message = document.getElementById('userEditProfileMessage');

    document.getElementById('userEditProfileSaveBtn').disabled = true;

    Ytan.put('/auth/profile', {
        firstname: firstname,
        lastname: lastname,
        email: email,
        current_password: currentPassword
    }).then(answer => {
        Ytan.setToken(answer.token);

        user.firstname = answer.user.firstname;
        user.lastname = answer.user.lastname;
        user.email = answer.user.email;
        user.pending_email = answer.email_change_pending ? answer.pending_email : null;

        sessionStorage.setItem('user', JSON.stringify(user));
        updateProfileRowLabel();

        showToast(
            answer.email_change_pending
                ? t('user.confirmation_email_sent', { email: answer.pending_email })
                : t('user.profile_updated'),
            'success'
        );

        showUserWindow();
        navMenuBack();
    }).catch(err => {
        message.style.color = 'var(--color-danger)';
        message.textContent = apiErrorMessage(err);
        document.getElementById('userEditProfileSaveBtn').disabled = false;
    });
}

/**
 * Cancels a pending email-change request from the persistent notice shown
 * in showUserWindow() - does not touch the current (unconfirmed) address.
 */
function cancelPendingEmailChange() {
    Ytan.del('/auth/email-change').then(() => {
        user.pending_email = null;
        sessionStorage.setItem('user', JSON.stringify(user));
        showToast(t('user.pending_email_change_canceled'), 'info');
        showUserWindow();
    }).catch(err => {
        showToast(apiErrorMessage(err), 'error');
    });
}

/**
 * Self-service account deletion (AccountDeletionController): explains what
 * happens to the user's content, asks for the password and mails a link
 * valid for 60 minutes - only that link deletes the account. While a request
 * is pending this screen (and a notice in the profile) offers to withdraw it.
 */
function showAccountDeletion() {
    var title = t('account_deletion.button');
    openProfileSub(title, '<div class="nav-form-message">' + t('watch.loading') + '</div>' + navCancelButtonHtml());

    Ytan.get('/auth/account-deletion').then(answer => {
        var data = answer.data;
        user.pending_account_deletion_expires_at = data.pending_expires_at;
        sessionStorage.setItem('user', JSON.stringify(user));
        var html;

        if (data.pending_expires_at) {
            html = '<div class="nav-form-message">' + t('account_deletion.pending_explained', {
                email: escapeHTML(user.email),
                time: accountDeletionTime(data.pending_expires_at)
            }) + '</div>' +
                '<button id="userAccountDeletionCancelBtn" class="nav-btn-primary" type="button" data-on-click="cancelAccountDeletion();"><i class="material-icons-round">undo</i>&nbsp;' + t('account_deletion.cancel_button') + '</button>';
        } else if (data.blocked) {
            html = '<div class="nav-form-message" style="color: var(--color-danger);">' + t('error.' + data.blocked) + '</div>';
        } else {
            var p = data.preview;
            html = '<div class="nav-form-message">' + t('account_deletion.intro') + '</div>' +
                '<ul class="account-deletion-list">' +
                    '<li>' + t('account_deletion.private_part', accountDeletionCounts(p.private)) + '</li>' +
                    '<li>' + t('account_deletion.public_part', accountDeletionCounts(p.public)) + '</li>' +
                    '<li>' + t('account_deletion.rest_part') + '</li>' +
                '</ul>' +
                '<div class="nav-form-message" style="color: var(--color-danger);"><strong>' + t('account_deletion.irreversible') + '</strong></div>' +
                '<div class="nav-field"><label for="userAccountDeletionPassword">' + t('user.current_password_label') + '</label><div class="password-input-wrapper"><input id="userAccountDeletionPassword" type="password" autocomplete="current-password" data-on-keypress="clickOnEnter(event, \'userAccountDeletionBtn\');">' + passwordToggleButtonHtml('userAccountDeletionPassword') + '</div></div>' +
                '<div class="nav-form-message" id="userAccountDeletionMessage"></div>' +
                '<button id="userAccountDeletionBtn" class="nav-btn-secondary nav-btn-danger" type="button" data-on-click="requestAccountDeletion();"><i class="material-icons-round">delete_forever</i>&nbsp;' + t('account_deletion.request_button') + '</button>';
        }
        openProfileSub(title, html + navCancelButtonHtml());
    }).catch(err => {
        openProfileSub(title, '<div class="nav-form-message">' + apiErrorMessage(err) + '</div>' + navCancelButtonHtml());
    });
}

/** Counts of a preview block as t() vars. */
function accountDeletionCounts(counts) {
    return { poi: counts.poi || 0, route: counts.route || 0, area: counts.area || 0, tour: counts.tour || 0 };
}

/** "2026-11-13 15:42:10" (server time) -> "15:42". */
function accountDeletionTime(expiresAt) {
    return String(expiresAt).substring(11, 16);
}

function requestAccountDeletion() {
    var password = document.getElementById('userAccountDeletionPassword').value;
    var message = document.getElementById('userAccountDeletionMessage');
    var button = document.getElementById('userAccountDeletionBtn');
    button.disabled = true;

    Ytan.post('/auth/account-deletion', { password: password }).then(() => {
        showToast(t('account_deletion.mail_sent', { email: user.email }), 'success');
        showAccountDeletion();
    }).catch(err => {
        message.style.color = 'var(--color-danger)';
        message.textContent = apiErrorMessage(err);
        button.disabled = false;
    });
}

function cancelAccountDeletion() {
    Ytan.del('/auth/account-deletion').then(() => {
        user.pending_account_deletion_expires_at = null;
        sessionStorage.setItem('user', JSON.stringify(user));
        showToast(t('account_deletion.canceled'), 'info');
        showUserWindow();
        if (navMenuStack[navMenuStack.length - 1] === 'profile-sub') {
            navMenuBack();
        }
    }).catch(err => {
        showToast(apiErrorMessage(err), 'error');
    });
}

/**
 * Shows/hides the sidemenu's "Administration" entry (links to /admin) based
 * on the current user's is_admin flag. Called after login, logout, and the
 * boot-time /auth/me revalidation.
 */
function updateAdminMenuVisibility() {
    document.getElementById('adminMenuBtn').style.display = user.is_admin ? '' : 'none';
}

/**
 * Shows/hides the sidemenu's "Pending changes" entry based on sign-in state
 * AND on offline-sync.js's pendingChangesCache actually holding something -
 * showing an always-visible row for an empty queue was itself the
 * complaint (todo.md), on top of the original signed-out case: a
 * signed-out user can't create offline changes in the first place
 * (savePoi()/saveRoute()/saveArea() all require a logged-in user before
 * queuing anything in offline-sync.js). Hidden by default in the markup,
 * same fail-closed pattern as updateAdminMenuVisibility(). Called from the
 * same places as that function, plus offline-sync.js's
 * refreshPendingChanges() (the queue can change without a login/logout in
 * between).
 */
function updatePendingChangesMenuVisibility() {
    document.getElementById('pendingChangesMenuRow').style.display = (user.id !== null && pendingChangesCache.length > 0) ? '' : 'none';
}

/**
 * Reflects the current sign-in state as the "Profile" root menu row's
 * subtitle (e.g. "Signed in as cst" / "Not signed in"). Called from the
 * same places as updateAdminMenuVisibility().
 */
function updateProfileRowLabel() {
    document.getElementById('profileRowSub').textContent = user.id !== null ? t('user.signed_in_as', { username: user.username }) : t('app.nav.not_signed_in');
}

/**
 * JWTs are stateless - there is no server-side session to invalidate, so
 * logging out just discards the locally stored token and resets the UI to
 * the public (unauthenticated) view.
 */
function logoutUser() {
    // Defense-in-depth, on top of offline-cache.js's own exact-key
    // matching (which already stops the app's UI from ever reading this
    // user's cached "mine_public" data back once someone else is logged
    // in/out): actively removes it from IndexedDB too, rather than leaving
    // it sitting there indefinitely for anyone with direct device/DevTools
    // access to the same browser profile.
    clearOfflineCacheForUser(user.id);

    Ytan.setToken(null);
    user = initUser();
    watchStatus = null;
    sessionStorage.removeItem('user');
    closeUserWindow();
    cancelEditRoute();
    closePoiEditWindow();
    document.getElementById('routeButton').classList.remove('active');
    updateLandingExampleButton(); // hides it and ends a running tool
    updateProfileRowLabel();
    updateAdminMenuVisibility();
    updatePendingChangesMenuVisibility();
    updateGpxImportMenuVisibility();
    updateGoogleSearchAllowed();
    resetSearchState();
    deleteRoutes();
    deleteAreas();
    areas = [];
    getPublicPois();
    getPublicRoutes();
    getPublicAreas();
    // Pre-existing gap: unlike POIs/routes/areas above, tours[] was never
    // reset/reloaded here - the previous user's tour list kept showing
    // until a full page reload. Fixed alongside this change since it's the
    // same "don't leak/strand a previous user's data" concern.
    getPublicTours();
    disablePoiButton();
    infoWindow.close();
}

/**
 * "Sign out on all devices": the server invalidates every token of this
 * user (POST /auth/logout-all, token_version) and sends a fresh one, so this
 * device stays signed in - the way to end a session on a lost phone or a
 * stolen token, since JWTs here are valid for years.
 */
function logoutEverywhere() {
    showConfirmDialog(t('user.logout_all_confirm'), { type: 'danger', confirmLabel: t('user.logout_all_button') }).then(confirmed => {
        if (!confirmed) {
            return;
        }
        Ytan.post('/auth/logout-all', {}).then(answer => {
            Ytan.setToken(answer.token);
            showToast(t('user.logout_all_done'), 'success');
        }).catch(err => {
            showToast(apiErrorMessage(err), 'error');
        });
    });
}

function loginUser() {
    document.getElementById('userLoginUsername').disabled = true;
    document.getElementById('userLoginPassword').disabled = true;
    document.getElementById('userLoginBtn').disabled = true;

    var loginData = {
        username: document.getElementById('userLoginUsername').value,
        password: document.getElementById('userLoginPassword').value
    }

    Ytan.post('/auth/login', loginData).then(answer => {
        log("loginUser()", LOG_INFO, answer);

        document.getElementById('userLoginUsername').disabled = false;
        document.getElementById('userLoginPassword').disabled = false;
        document.getElementById('userLoginBtn').disabled = false;

        Ytan.setToken(answer.token);

        applyUserData(answer.user);
        closeUserWindow();
        getPoisByUserId(user.id);
        getRoutesByUserId(user.id);
        // own private areas and tours appear right after login, not only after a reload
        getAreasByUserId(user.id);
        getToursByUserId(user.id);
        updateProfileRowLabel();
        updateAdminMenuVisibility();
        updatePendingChangesMenuVisibility();
        updateGpxImportMenuVisibility();
        updateGoogleSearchAllowed();
        enablePoiButton();
        loadWatchStatus();
    }).catch(err => {
        document.getElementById('userLoginUsername').disabled = false;
        document.getElementById('userLoginPassword').disabled = false;
        document.getElementById('userLoginBtn').disabled = false;
        showToast(t('user.login_failed', { error: apiErrorMessage(err) }), 'error');
    });
}
