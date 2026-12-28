// BTTC Admin Shell
// Handles authentication and top-level tool navigation.
// Each tool is a self-contained component defined in its own file.
// Load order in index.html: admin.js → audit.js → events.js → shell.js

const { createApp, ref, reactive, computed, onMounted, onUnmounted } = Vue;

// The server checks an HttpOnly cookie and this page's key (setAdminTabKey in
// bttc-utils.js) on every admin request. The key is not stored anywhere, so
// reloading or leaving the page signs the admin out.

const AdminShell = {
  components: {
    'approvals-panel': ApprovalsPanel,
    'audit-panel': AuditPanel,
    'events-panel': EventsPanel
  },
  setup() {
    const isAuthenticated = ref(false);
    const username = ref('');
    const password = ref('');
    const loginError = ref('');
    const isLoggingIn = ref(false);
    const isLocalDevMode = ref(false);
    const activeTab = ref('approvals');

    onMounted(() => {
      const apiUrl = typeof ENV !== 'undefined' ? ENV.API_URL : '/.netlify/functions/api';
      isLocalDevMode.value = apiUrl.includes('localhost') || apiUrl.includes('0.0.0.0') || apiUrl.includes('127.0.0.1');
      window.addEventListener('bttc-admin-login-required', handleLoginRequired);
      window.addEventListener('pagehide', endSession);
    });

    onUnmounted(() => {
      window.removeEventListener('bttc-admin-login-required', handleLoginRequired);
      window.removeEventListener('pagehide', endSession);
    });

    // Also when leaving the page: the Back button can bring it back as it was
    const endSession = () => {
      setAdminTabKey(null);
      isAuthenticated.value = false;
    };

    const handleLoginRequired = () => {
      endSession();
      loginError.value = 'Your session has ended. Please sign in again.';
    };

    const loginUrl = (apiUrl) => `${apiUrl.replace(/\/api$/, '')}/admin-login`;

    const login = async () => {
      loginError.value = '';
      isLoggingIn.value = true;

      if (!username.value.trim()) {
        loginError.value = 'Please enter a username.';
        isLoggingIn.value = false;
        return;
      }
      if (!password.value) {
        loginError.value = 'Please enter a password.';
        isLoggingIn.value = false;
        return;
      }

      try {
        const apiUrl = typeof ENV !== 'undefined' ? ENV.API_URL : '/.netlify/functions/api';
        const isLocalDev = apiUrl.includes('localhost') || apiUrl.includes('0.0.0.0') || apiUrl.includes('127.0.0.1');
        isLocalDevMode.value = isLocalDev;

        if (isLocalDev) {
          // Talking straight to a local API, with no proxy. Set ADMIN_USERNAME and
          // ADMIN_PASSWORD in your local env.js; there are no defaults.
          const localUsername = typeof ENV !== 'undefined' ? ENV.ADMIN_USERNAME : undefined;
          const localPassword = typeof ENV !== 'undefined' ? ENV.ADMIN_PASSWORD : undefined;
          if (localUsername && localPassword && username.value.trim() === localUsername && password.value === localPassword) {
            isAuthenticated.value = true;
            password.value = '';
          } else {
            loginError.value = 'Invalid username or password.';
          }
        } else {
          const response = await fetch(loginUrl(apiUrl), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: username.value.trim(), password: password.value })
          });
          const data = await response.json();
          if (response.ok && data.success) {
            setAdminTabKey(data.tabKey);
            isAuthenticated.value = true;
            password.value = '';
          } else {
            loginError.value = data.message || 'Invalid username or password.';
          }
        }
      } catch (err) {
        console.error('[AdminShell] Login error:', err);
        loginError.value = 'Unable to connect to authentication server. Please try again.';
      } finally {
        isLoggingIn.value = false;
      }
    };

    const logout = () => {
      if (!isLocalDevMode.value) {
        const apiUrl = typeof ENV !== 'undefined' ? ENV.API_URL : '/.netlify/functions/api';
        // Tidies up the cookie. If this fails, endSession still ends the session:
        // the cookie is no use without this page's key
        fetch(loginUrl(apiUrl), { method: 'DELETE' }).catch(() => {});
      }
      endSession();
      username.value = '';
      password.value = '';
      loginError.value = '';
    };

    const handleLoginKeypress = (event) => {
      if (event.key === 'Enter') login();
    };

    return {
      isAuthenticated,
      username,
      password,
      loginError,
      isLoggingIn,
      isLocalDevMode,
      activeTab,
      login,
      logout,
      handleLoginKeypress
    };
  },

  template: `
    <div v-if="!isAuthenticated">
      <div class="login-container">
        <h3>Admin Login</h3>
        <div v-if="isLocalDevMode" class="dev-mode-banner">
          🔧 Local Development Mode
        </div>
        <div v-if="loginError" class="error-message" role="alert">
          {{ loginError }}
        </div>
        <div class="form-group">
          <label for="username">Username</label>
          <input
            id="username"
            v-model="username"
            type="text"
            placeholder="Enter username"
            :class="{ error: loginError }"
            @keypress="handleLoginKeypress"
            autocomplete="username"
          />
        </div>
        <div class="form-group">
          <label for="password">Password</label>
          <input
            id="password"
            v-model="password"
            type="password"
            placeholder="Enter password"
            :class="{ error: loginError }"
            @keypress="handleLoginKeypress"
            autocomplete="current-password"
          />
        </div>
        <button class="login-button" @click="login" :disabled="isLoggingIn">
          {{ isLoggingIn ? 'Logging in...' : 'Login' }}
        </button>
      </div>
    </div>

    <div v-else class="admin-shell">
      <div class="admin-shell-header">
        <nav class="admin-tabs" aria-label="Admin sections">
          <button
            class="admin-tab"
            :class="{ active: activeTab === 'approvals' }"
            :aria-current="activeTab === 'approvals' ? 'page' : undefined"
            @click="activeTab = 'approvals'"
          >Registration Approvals</button>
          <button
            class="admin-tab"
            :class="{ active: activeTab === 'audit' }"
            :aria-current="activeTab === 'audit' ? 'page' : undefined"
            @click="activeTab = 'audit'"
          >Audit Log</button>
          <button
            class="admin-tab"
            :class="{ active: activeTab === 'events' }"
            :aria-current="activeTab === 'events' ? 'page' : undefined"
            @click="activeTab = 'events'"
          >Events</button>
        </nav>
        <button class="logout-button" @click="logout">Logout</button>
      </div>

      <approvals-panel v-if="activeTab === 'approvals'"></approvals-panel>
      <audit-panel v-if="activeTab === 'audit'"></audit-panel>
      <events-panel v-if="activeTab === 'events'"></events-panel>
    </div>
  `
};

const app = createApp({
  components: { 'admin-shell': AdminShell },
  template: '<admin-shell></admin-shell>'
});

app.mount('#vue-admin-app');
