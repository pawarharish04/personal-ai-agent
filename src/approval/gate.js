const crypto = require('crypto');

class ApprovalGate {
  constructor(db, getWindow, timeoutMs = 120000) {
    this.timeoutMs = timeoutMs;
    this.db = db;
    this.getWindow = getWindow;
    this.pendingRequests = new Map(); // id -> { resolve, toolName, params }
  }

  /**
   * Request user approval for a risky tool call.
   * Blocks execution until the user confirms or denies in the UI.
   * Writes decision + outcome to local audit_log (with risk_level from db.js map).
   */
  async requestApproval(toolName, params, executeFn, summary = '') {
    const id = crypto.randomUUID();
    const window = typeof this.getWindow === 'function' ? this.getWindow() : this.getWindow;

    if (!window) {
      // No window available — decline for safety
      this.db.logAudit(toolName, params, 'declined', 'No window available for approval');
      return {
        success: false,
        error: 'Approval dialog unavailable. Action declined for privacy and security.'
      };
    }

    // Create approval promise — resolved by handleUserResponse
    const approvalPromise = new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.pendingRequests.delete(id)) resolve({ approved: false, timedOut: true });
      }, this.timeoutMs);
      this.pendingRequests.set(id, { resolve, toolName, params, timer });
    });

    window.webContents.send('approval:request', { id, toolName, params, summary });

    const { approved, timedOut } = await approvalPromise;

    if (!approved) {
      this.db.logAudit(toolName, params, 'declined', timedOut ? 'Approval timed out' : 'User denied action');
      return {
        success: false,
        userDeclined: true,
        message: timedOut
          ? `Action '${toolName}' was DECLINED because approval timed out.`
          : `Action '${toolName}' was DECLINED by the user.`
      };
    }

    // User approved — log first, then execute, then update outcome
    const auditId = this.db.logAudit(toolName, params, 'approved');

    try {
      const result = await executeFn(params);
      this.db.updateAuditOutcome(auditId, 'success');
      return { success: true, result };
    } catch (err) {
      this.db.updateAuditOutcome(auditId, `failed: ${err.message}`);
      return { success: false, error: err.message };
    }
  }

  /** Called by IPC listener when user clicks Approve or Deny in the UI. */
  handleUserResponse(id, approved) {
    if (this.pendingRequests.has(id)) {
      const request = this.pendingRequests.get(id);
      clearTimeout(request.timer);
      this.pendingRequests.delete(id);
      request.resolve({ approved });
    }
  }
}

module.exports = { ApprovalGate };
