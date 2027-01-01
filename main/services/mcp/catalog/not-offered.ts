/** Routes no agent is offered, by reason. */
export const NOT_OFFERED: Readonly<Record<string, string>> = {
  "The assistant's own chats, credentials, credits and access": `
DELETE ai/assignments/:capability
PUT ai/assignments/:capability
POST ai/batches/:id/undo
POST ai/chat
POST ai/chat/stream
GET ai/confirmations
POST ai/confirmations/:id/cancel
POST ai/confirmations/:id/confirm
GET ai/confirmations/:id/menu-draft
GET ai/credits
GET ai/credits/charges
POST ai/credits/checkout
POST ai/credits/redeem
GET ai/daily-summary
PUT ai/daily-summary
POST ai/daily-summary/preview
DELETE ai/history
GET ai/history
DELETE ai/history/:id
GET ai/history/:id
PATCH ai/history/:id
GET ai/images
DELETE ai/images/:id
GET ai/images/:id
POST ai/images/:id/attach
GET ai/images/:id/file
POST ai/images/estimate
POST ai/images/generate
GET ai/images/options
PUT ai/mcp/config
GET ai/mcp/status
DELETE ai/pricing
GET ai/pricing
PUT ai/pricing
GET ai/proposals
POST ai/proposals
POST ai/proposals/:id/apply
POST ai/proposals/:id/discard
GET ai/providers
POST ai/providers
DELETE ai/providers/:id
PUT ai/providers/:id
GET ai/providers/:id/models
POST ai/providers/:id/models/refresh
POST ai/providers/:id/test
GET ai/settings
PUT ai/settings
GET ai/status
GET ai/tool-settings
PUT ai/tool-settings
GET ai/tools
POST ai/transcribe
POST ai/mcp/tokens
PATCH ai/mcp/tokens/:id
DELETE ai/mcp/tokens/:id
GET ai/mcp/approvals
POST ai/mcp/approvals/:id/approve
POST ai/mcp/approvals/:id/decline
POST ai/mcp/approvals/:id/finish
`,
  'Removes the record of what was done': `
POST audit/prune
`,
  'Sign-in, passwords and first setup belong to a person': `
GET auth/kds-status
POST auth/login
POST auth/logout
GET auth/me
POST auth/password/change
POST auth/pin-login
GET auth/pin-users
POST auth/pin/change
POST auth/recover-password
POST auth/recover-password/cloud/complete
POST auth/recover-password/cloud/request
GET auth/recover-password/cloud/status
GET auth/recover-password/cloud/verification
POST auth/refresh
POST auth/setup/initialize
POST auth/setup/restore
POST auth/setup/seed
GET auth/setup/status
POST auth/tenants/select
`,
  'Device pairing: gives access to the store': `
DELETE connect/devices
DELETE connect/devices/:deviceId
PUT connect/devices/:deviceId/name
PUT connect/enabled
POST connect/pairing
POST connect/pairing/decision
PUT connect/server
`,
  'Screen plumbing, no store data': `
GET customer-display/feed
POST diagnostics/capture
POST diagnostics/event
GET kds-info
GET more-apps
GET more-apps/revflo
GET pos-info
GET review-prompt/eligibility
POST review-prompt/events
GET revflo-nudge/eligibility
POST revflo-nudge/events
GET roadmap
PUT roadmap/:id/vote
GET server-app-info
`,
  'Secret or pairing step': `
POST db-tools/master-pin/reset
DELETE gateway
POST gateway/enroll
POST gateway/verify
GET settings/customer-display/tokens
POST settings/customer-display/tokens
DELETE settings/customer-display/tokens/:id
GET whatsapp/pairing-code
GET whatsapp/qr
`,
  'Copy of the whole database, including staff records': `
GET db/download
GET db/export
`,
  'Raw tables; never raw SQL': `
GET db/tables
`,
  'Switches the whole app to the demo store': `
POST demo/delete
POST demo/enter
POST demo/exit
POST demo/reset
GET demo/status
GET demo/virtual-prints
POST demo/virtual-prints
GET demo/virtual-prints/:id/pdf
`,
  'Bundle for support staff, sent by a person': `
GET diagnostics/support-bundle
`,
  'Kitchen screen pairing and layout': `
GET kds/display
GET kds/pairing
POST kds/pairing
PUT kds/view
`,
  'Signs in to an outside account': `
POST partners/:provider/connect
POST settings/dropbox/connect
POST settings/dropbox/disconnect
POST settings/google-drive/connect
POST settings/google-drive/disconnect
POST whatsapp/cancel-pairing
POST whatsapp/connect
POST whatsapp/disable
POST whatsapp/disconnect
POST whatsapp/enable
`,
  'Image file': `
GET products/:id/image
`,
  'Makes the store computer open a web address': `
POST products/fetch-url
`,
  'Certificates and network trust': `
POST secure-network/acknowledge
GET secure-network/ca.cer
GET secure-network/ca.pem
POST secure-network/diagnostics
PUT secure-network/enabled
POST secure-network/repair
POST secure-network/reset
GET secure-network/status
GET secure-network/trust-info
`,
  'Account ownership and data deletion': `
POST settings/cloud/account/verification
POST settings/cloud/delete-data
POST settings/cloud/delete-data/cancel
POST settings/cloud/register
POST settings/cloud/stop-all
`,
  'Privacy choice for a person': `
GET settings/diagnostics-prompt
POST settings/diagnostics-prompt
GET settings/product-analytics
PUT settings/product-analytics
`,
  'Audio file': `
POST sounds
PUT sounds/:id
GET sounds/:id/data
`,
  "Sends a message in a person's name": `
POST support-ticket
GET support-ticket/:clientTicketId/status
GET support-ticket/diagnostics-preview
POST support-ticket/pre-login
GET support-ticket/pre-login/:clientTicketId/status
GET support-ticket/pre-login/profile
GET support-ticket/profile
`,
  'Secret table links': `
POST table-qr/render
`,
  'Second address of /api/staff': `
GET users
POST users
GET users/:id
PUT users/:id
POST users/:id/deactivate
POST users/:id/reactivate
GET users/approvers
`,
  'Second address of /api/bills/:id/discount': `
POST bills/:id/applyDiscount
`,
};
