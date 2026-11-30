/**
 * services/email.js
 * Third-Party Email Notification Service for LostConnect
 * Integrates with Brevo's HTTPS API; test mode is always a local no-op transport.
 */

const BREVO_API_URL = 'https://api.brevo.com/v3/smtp/email';
const EMAIL_REQUEST_TIMEOUT_MS = 10000;

async function sendEmail({ recipientEmail, subject, text, html }) {
  if (process.env.NODE_ENV === 'test') {
    return {
      messageId: 'lostconnect-test-email-suppressed',
      previewUrl: null,
      mode: 'test_mock'
    };
  }

  const apiKey = process.env.BREVO_API_KEY;
  const from = process.env.EMAIL_FROM;
  if (!apiKey || !from) {
    throw new Error('BREVO_API_KEY and EMAIL_FROM are required for email delivery outside test mode.');
  }

  let response;
  try {
    response = await fetch(BREVO_API_URL, {
      method: 'POST',
      headers: {
        'api-key': apiKey,
        Accept: 'application/json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        sender: {
          name: process.env.EMAIL_FROM_NAME || 'LostConnect',
          email: from
        },
        to: [{ email: recipientEmail }],
        subject,
        textContent: text,
        ...(html ? { htmlContent: html } : {})
      }),
      signal: AbortSignal.timeout(EMAIL_REQUEST_TIMEOUT_MS)
    });
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') {
      const timeoutError = new Error('Brevo email API request timed out.');
      timeoutError.code = 'ETIMEDOUT';
      timeoutError.command = 'HTTPS';
      throw timeoutError;
    }
    throw error;
  }

  let result = {};
  try {
    const body = await response.json();
    if (body && typeof body === 'object') result = body;
  } catch {
    if (response.ok) throw new Error('Brevo email API returned an invalid response.');
  }
  if (!response.ok) {
    const error = new Error(
      typeof result.message === 'string'
        ? result.message
        : `Brevo email API rejected the request with status ${response.status}.`
    );
    error.code = 'EBREVO';
    error.responseCode = response.status;
    error.command = 'HTTPS';
    throw error;
  }

  return {
    messageId: typeof result.messageId === 'string' ? result.messageId : null,
    previewUrl: null,
    mode: 'brevo_api'
  };
}

/**
 * Generates branded HTML email for a strong potential match
 */
function buildMatchEmailHTML({ studentName, lostItem, matchedFoundItem, matchPercentage }) {
  const appBaseUrl = process.env.APP_BASE_URL || 'http://localhost:5173';
  return `
  <!DOCTYPE html>
  <html>
  <head>
    <meta charset="utf-8">
    <style>
      body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #F8F4EC; color: #232B25; margin: 0; padding: 24px; }
      .card { max-width: 600px; margin: 0 auto; background: #ffffff; border-radius: 20px; overflow: hidden; border: 1px solid #E4DAC7; box-shadow: 0 4px 20px rgba(45, 68, 50, 0.08); }
      .header { background: #2D4432; color: #FCFAF6; padding: 28px 32px; text-align: center; }
      .badge { display: inline-block; background: #698F6F; color: #ffffff; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 1px; padding: 4px 12px; border-radius: 9999px; margin-bottom: 10px; }
      .title { font-size: 22px; font-weight: 800; margin: 0; }
      .content { padding: 32px; }
      .match-banner { background: #E7EFE8; border: 1px solid #B5CEB8; border-radius: 14px; padding: 16px; margin-bottom: 24px; display: flex; align-items: center; justify-content: space-between; }
      .match-score { font-size: 26px; font-weight: 800; color: #2D4432; }
      .details-grid { background: #FCFAF6; border: 1px solid #EFE8DC; border-radius: 14px; padding: 18px; margin-bottom: 24px; }
      .detail-row { margin-bottom: 10px; font-size: 13px; line-height: 1.5; }
      .detail-label { font-weight: 700; color: #526056; text-transform: uppercase; font-size: 11px; letter-spacing: 0.5px; }
      .btn { display: block; background: #527558; color: #ffffff !important; text-decoration: none; text-align: center; padding: 14px 24px; border-radius: 12px; font-weight: 700; font-size: 14px; margin-top: 20px; }
      .footer { background: #F8F4EC; padding: 18px 32px; font-size: 11px; color: #718276; text-align: center; border-top: 1px solid #E4DAC7; }
    </style>
  </head>
  <body>
    <div class="card">
      <div class="header">
        <div class="badge">LostConnect &bull; Christ University</div>
        <h1 class="title">Potential Match Detected!</h1>
      </div>
      <div class="content">
        <p>Dear <strong>${studentName || 'Student'}</strong>,</p>
        <p>Our in-process TF-IDF algorithm has detected a high-confidence match for the belonging you reported lost.</p>

        <div class="match-banner">
          <div>
            <div style="font-size: 12px; font-weight: bold; color: #527558; text-transform: uppercase;">Confidence Score</div>
            <div style="font-size: 14px; color: #38433B;">High AI Similarity Rating</div>
          </div>
          <div class="match-score">${matchPercentage}</div>
        </div>

        <div class="details-grid">
          <div class="detail-row">
            <span class="detail-label">Your Reported Item:</span><br>
            <strong>${lostItem.title}</strong> (${lostItem.category || 'General'}) &bull; Lost near ${lostItem.approxLocation || 'Campus'}
          </div>
          <hr style="border: 0; border-top: 1px dashed #E4DAC7; margin: 12px 0;">
          <div class="detail-row">
            <span class="detail-label">Cataloged Found Item:</span><br>
            <strong>${matchedFoundItem.title}</strong>
          </div>
          <div class="detail-row">
            <span class="detail-label">Current Custody Location:</span><br>
            ${matchedFoundItem.custodyLocation || matchedFoundItem.location || 'Central Security Desk (Room 104)'}
          </div>
          <div class="detail-row">
            <span class="detail-label">Description Snippet:</span><br>
            <em>"${matchedFoundItem.description || 'Verified in campus custody'}"</em>
          </div>
        </div>

        <p style="font-size: 13px; color: #526056; line-height: 1.5;">
          <strong>Next Steps:</strong> Visit <strong>Central Block, Ground Floor, Room 104</strong> or click below to review the claim pass and verify proof of ownership.
        </p>

        <a href="${appBaseUrl}/#my-reports" class="btn">View &amp; Claim Item on LostConnect</a>
      </div>
      <div class="footer">
        LostConnect &bull; Automated Campus Recovery System &bull; Christ (Deemed to be University)<br>
        Room 104, Central Block &bull; security.lostfound@christuniversity.in
      </div>
    </div>
  </body>
  </html>
  `;
}

/**
 * Dispatches a match notification email
 * @param {object} params
 * @returns {Promise<object>} { success, previewUrl, messageId, mode }
 */
async function sendMatchNotificationEmail({
  recipientEmail,
  studentName = 'Test Student',
  lostItem,
  matchedFoundItem,
  matchScore,
  matchPercentage
}) {
  try {
    const to = recipientEmail || 'test.student@example.com';
    const pct = matchPercentage || `${Math.round(matchScore * 100)}%`;

    const htmlContent = buildMatchEmailHTML({
      studentName,
      lostItem,
      matchedFoundItem,
      matchPercentage: pct
    });

    const result = await sendEmail({
      recipientEmail: to,
      subject: `[LostConnect Alert] Potential Match Found for Your ${lostItem.title} (${pct} Match)`,
      text: `Great news! We found a potential match (${pct}) for your lost item "${lostItem.title}". It is currently held at ${matchedFoundItem.custodyLocation || matchedFoundItem.location}. Visit Central Block Room 104 to claim it.`,
      html: htmlContent
    });

    return {
      success: true,
      ...result,
      recipient: to
    };
  } catch (err) {
    console.error('[Email Dispatch Error]:', err.message);
    return {
      success: false,
      error: err.message
    };
  }
}

/**
 * Quick test email sender
 */
async function sendTestEmail(targetEmail) {
  return sendMatchNotificationEmail({
    recipientEmail: targetEmail || 'test.student@example.com',
    studentName: 'Test Student',
    lostItem: {
      title: 'Apple AirPods Pro',
      category: 'Electronics',
      approxLocation: 'Central Library 3rd Floor'
    },
    matchedFoundItem: {
      title: 'Apple AirPods Pro (2nd Gen)',
      location: 'Central Library Quiet Study',
      custodyLocation: 'Central Security Desk (Room 104)',
      description: 'Found tucked next to charging socket in white MagSafe case.'
    },
    matchScore: 0.94,
    matchPercentage: '94%'
  });
}

async function sendTransactionalEmail({ recipientEmail, subject, text }) {
  return sendEmail({ recipientEmail, subject, text });
}

module.exports = {
  sendTransactionalEmail,
  sendMatchNotificationEmail,
  sendTestEmail
};
