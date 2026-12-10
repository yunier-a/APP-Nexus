(function () {
  async function request(path, options) {
    const config = options || {};
    const response = await fetch(`/api${path}`, {
      method: config.method || "GET",
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        "X-Requested-With": "XMLHttpRequest"
      },
      body: config.body === undefined ? undefined : JSON.stringify(config.body)
    });
    if (response.status === 204) return null;
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(payload.error || "No se pudo completar la solicitud.");
      error.status = response.status;
      throw error;
    }
    return payload;
  }

  window.nexusApi = {
    get: path => request(path),
    post: (path, body) => request(path, { method: "POST", body: body || {} }),
    patch: (path, body) => request(path, { method: "PATCH", body }),
    register: body => request("/auth/register", { method: "POST", body }),
    login: body => request("/auth/login", { method: "POST", body }),
    logout: () => request("/auth/logout", { method: "POST" })
  };
})();
