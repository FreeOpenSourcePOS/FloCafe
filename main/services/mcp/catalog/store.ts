/** One operation per line: class | method and path | permissions | summary | body fields | query fields. */
export const STORE_OPERATIONS = `
read | GET ai/usage | ai.manage | AI usage and estimated cost |  | days
read | GET audit | audit.view | Search the audit log |  | limit cursor preset from to time_from time_to q actor actor_type role category action severity outcome source entity_type entity_id terminal amount_min amount_max order
read | GET audit/:id | audit.view | Get one audit entry
approve | GET audit/export | audit.view+audit.export | Export the audit log as CSV |  | format preset from to time_from time_to q actor actor_type role category action severity outcome source entity_type entity_id terminal amount_min amount_max order
read | GET audit/facets | audit.view | Filters available for the audit log |  | preset from to time_from time_to q actor actor_type role category action severity outcome source entity_type entity_id terminal amount_min amount_max order
read | GET authorization/audit | authorization.manage | History of permission changes |  | limit before_id
read | GET authorization/catalog | authorization.manage | Every permission and its default roles
read | GET authorization/menu-access | authorization.manage | Menu categories each role and person can sell
approve | PUT authorization/menu-access/roles/:id | authorization.manage | Limit the menu categories a role can sell | mode category_ids revision
approve | PUT authorization/menu-access/users/:id | authorization.manage | Limit the menu categories one person can sell | mode category_ids revision
read | GET authorization/roles | authorization.manage | Permissions of each role
approve | PUT authorization/roles/:role | authorization.manage | Change the permissions of a role | overrides revision
read | GET authorization/users | authorization.manage | Permission overrides of all staff
read | GET authorization/users/:userId | authorization.manage | Effective permissions of one person
approve | PUT authorization/users/:userId | authorization.manage | Change the permissions of one person | overrides revision
approve | DELETE authorization/users/:userId/overrides | authorization.manage | Return one person to their role's permissions | revision
read | GET connect/devices | mobile-access.manage | Phones and tablets paired with this store
read | GET connect/status | cloud.manage/mobile-access.manage | State of remote access for staff devices
read | GET counters | pos.use/orders.read/orders.create/payments.take/settings.view/settings.manage | List counters |  | include_inactive all
approve | POST counters | settings.manage | Create a counter | name role is_active sort_order
approve | DELETE counters/:id | settings.manage | Delete a counter
read | GET counters/:id | pos.use/orders.read/orders.create/payments.take/settings.view/settings.manage | Get one counter
approve | PUT counters/:id | settings.manage | Change a counter | name role is_active sort_order
approve | POST db-tools/apply-safe-fixes | database.manage | Apply repairs found by the database check | findingIds
read | GET db-tools/backups | database.manage | List backups on this computer |  | limit cursor
screen | POST db-tools/backups/:fileName/delete | database.manage | Delete a backup file
screen | POST db-tools/currency-reset | database.manage | Change the currency, erasing sales records | currency current_currency confirmation_phrase
read | GET db-tools/currency-reset-impact | database.manage | What changing the currency would erase
read | GET db-tools/health-check | database.manage | Check the database structure
screen | POST db-tools/purge-transactions | database.manage | Clear all sales and stock history before opening day | confirmation_phrase
read | GET db-tools/purge-transactions-impact | database.manage | What clearing test sales would erase
screen | POST db-tools/initialize | database.manage | Erase the store and start again | confirmation_phrase
read | GET db-tools/local-backup | database.manage | Automatic local backup settings
approve | PUT db-tools/local-backup | database.manage | Turn automatic local backups on or off | enabled
read | GET db-tools/master-pin/status | database.manage | Whether a Master PIN is set
write | POST db/backup | database.manage | Make a backup on this computer
screen | POST db/import | database.manage | Replace store data from an export file | data overwrite
screen | POST db/restore | database.manage | Restore a backup | confirmation selection_token
read | GET diagnostics/doctor | support.use | Run the store health checks
approve | POST diagnostics/doctor/actions/:actionId | support.use | Run a repair suggested by the health checks
read | GET diagnostics/health | support.use | State of the local services
approve | DELETE diagnostics/recent | settings.manage | Clear the list of technical errors
read | GET diagnostics/recent | support.use | Recent technical errors |  | limit
read | GET diagnostics/runtime-summary | support.use | Performance summary of this computer
approve | PUT gateway/api-access | settings.manage | Let the gateway reach the integration API | enabled
read | GET gateway/status | settings.view/settings.manage | State of the online ordering gateway |  | refresh
write | POST integrations/deliveries/:id/replay | integrations.manage | Send a delivery again
read | GET integrations/checks/:id | integrations.manage | State of a two-way connection check
read | GET integrations/keys | integrations.manage | List integration API keys, without secrets
approve | POST integrations/keys | integrations.manage | Create an integration API key; the person copies it in the app | label external_system scopes
approve | DELETE integrations/keys/:id | integrations.manage | Revoke an API key
approve | PATCH integrations/keys/:id | integrations.manage | Change the name or scopes of an API key | label scopes
approve | DELETE integrations/mappings/:system | integrations.manage+catalog.manage | Remove a link between a FloCafe record and an outside id | entity_type external_id
read | GET integrations/mappings/:system | integrations.manage+catalog.manage | Links between FloCafe records and the ids of an outside system
write | PUT integrations/mappings/:system | integrations.manage+catalog.manage | Link a FloCafe record to the id an outside system uses | entity_type entity_id external_id
read | GET integrations/settings | integrations.manage | Integration API switch and website write permissions
approve | PUT integrations/settings | integrations.manage | Turn the integration API on or off, and choose what websites may change | api_enabled menu_write_groups
read | GET integrations/webhooks | integrations.manage | List webhooks and their state
approve | POST integrations/webhooks | integrations.manage | Add a webhook; the person copies its secret in the app | label url event_types api_key_id
approve | DELETE integrations/webhooks/:id | integrations.manage | Delete a webhook
approve | PATCH integrations/webhooks/:id | integrations.manage | Change or switch a webhook | enabled label url event_types api_key_id
write | POST integrations/webhooks/:id/check | integrations.manage | Check a connection both ways with a signed event and a one-time code | api_key_id
read | GET integrations/webhooks/:id/deliveries | integrations.manage | Recent deliveries of a webhook |  | before_id
approve | POST integrations/webhooks/:id/secret | integrations.manage | Replace the signing secret of a webhook
write | POST integrations/webhooks/:id/test | integrations.manage | Send a signed test event to a webhook
read | GET kitchen-stations | kitchen.stations.manage | List kitchen stations
approve | POST kitchen-stations | kitchen.stations.manage | Create a kitchen station | name description printer_id printer_ip printer_port printer_name sort_order routing_mode category_ids product_ids
approve | DELETE kitchen-stations/:id | kitchen.stations.manage | Delete a kitchen station
read | GET kitchen-stations/:id | kitchen.stations.manage | Get one kitchen station
approve | PUT kitchen-stations/:id | kitchen.stations.manage | Change a kitchen station | name description printer_id printer_ip printer_port printer_name sort_order is_active routing_mode category_ids product_ids
approve | PUT kitchen-stations/:id/users | kitchen.stations.manage | Choose the staff of a kitchen station | user_ids
read | GET kitchen-stations/menu-items | kitchen.stations.manage | Menu items for station routing
read | GET kitchen-stations/route-preview | kitchen.stations.manage | Which stations a product goes to |  | product_id
read | GET online-payments | online-payments.manage | Online payment settings, without keys
approve | PUT online-payments | online-payments.manage | Change online payment settings; keys are entered in Settings | providerId allowPayNow expiryMinutes autoAcceptPaid
read | GET online-payments/manual-methods | online-payments.manage | Bank transfer and QR payment methods
approve | POST online-payments/manual-methods | online-payments.manage | Add a bank transfer or QR payment method | name instructions paymentUrl qrKind qrAccount qrPayeeName enabled sortOrder
approve | DELETE online-payments/manual-methods/:id | online-payments.manage | Delete a bank transfer or QR payment method
approve | PUT online-payments/manual-methods/:id | online-payments.manage | Change a bank transfer or QR payment method | name instructions paymentUrl qrKind qrAccount qrPayeeName enabled sortOrder
read | GET payment-methods | payment-methods.view | List payment methods |  | include_inactive
approve | POST payment-methods | payment-methods.manage | Add a payment method | name
approve | DELETE payment-methods/:id | payment-methods.manage | Delete a payment method
approve | PUT payment-methods/:id | payment-methods.manage | Change a payment method | name is_active sort_order
approve | POST payment-methods/:id/merge | payment-methods.manage | Merge a payment method into another | target_type target_id
read | GET payment-methods/merge-history | payment-methods.manage | Payment methods that were merged
read | GET print-templates | print-templates.view | List receipt templates
approve | POST print-templates | print-templates.manage | Create a receipt template | name payload origin derivedFrom
approve | PUT print-templates/:id | print-templates.manage | Change a receipt template | name payload
approve | POST print-templates/:id/activate | print-templates.manage | Use a receipt template
approve | POST print-templates/:id/archive | print-templates.manage | Archive a receipt template
read | GET print-templates/:id/export | print-templates.manage | Export a receipt template
read | GET print-templates/:id/payload | print-templates.view | Get the layout of a receipt template
approve | POST print-templates/:id/rollback | print-templates.manage | Go back to the previous version of a receipt template
approve | POST print-templates/import | print-templates.manage | Import a receipt template | file name fileName
read | GET printers | printers.manage/printing.execute | List printers
approve | POST printers | printers.manage | Add a printer | connection_type ip_address port paper_width text_size profile_id is_default cash_drawer_pulse_enabled name model
approve | DELETE printers/:id | printers.manage | Delete a printer
read | GET printers/:id | printers.manage | Get one printer
approve | PUT printers/:id | printers.manage | Change a printer | connection_type ip_address port paper_width text_size profile_id is_default cash_drawer_pulse_enabled name
approve | POST printers/:id/set-default | printers.manage | Make a printer the default
read | GET printers/:id/status | printers.manage | Check whether a printer answers |  | fresh
write | POST printers/:id/test | printers.manage | Print a test page | rasterProbe
read | GET printers/delivery-slip-payment/:orderId | printing.execute | Payment details for a delivery slip
read | GET printers/detect | printers.manage | Printers connected to this computer
read | GET printers/discover | printers.manage | Search the network for printers
screen | POST printers/kick-drawer | cash.movements.manage | Open the cash drawer
read | GET printers/kot-stations/:orderId | printing.execute | Kitchen stations an order prints to
write | POST printers/print-bill | printing.execute | Print a bill or receipt | billId orderId isReprint preview arabicShaping
write | POST printers/print-delivery-slip | printing.execute | Print a delivery slip | orderId arabicShaping
write | POST printers/print-kot | printing.execute | Print a kitchen ticket | orderId stationName items arabicShaping reprint cancellation itemIds stationId
write | POST printers/print-menu | catalog.view+printing.execute | Print the menu | paperWidth printerId includeInactive includeOutOfStock includeHidden includeDescriptions includeModifiers
write | POST printers/print-payment-ticket | printing.execute | Print a ticket to pay at the counter | orderId order_id printerId printer_id preview
read | GET printers/supported | printers.manage | Supported printer models
read | GET printers/staff-name/:orderId | printing.execute/orders.read | Name of who took an order, for printing |  | document
write | POST printers/test-active | printing.execute | Print a test page on the default printer
read | GET settings | settings.view | All store settings, without secrets
read | GET settings/:key | settings.view | Get one setting
approve | PUT settings/:key | settings.manage | Change one setting | value
read | GET settings/auto_lock_minutes | settings.view | Minutes before the screen locks
read | GET settings/bill-templates | print-templates.view | Built-in receipt layouts
read | GET settings/business | settings.view | Store name, address, currency and tax number
approve | PUT settings/business | settings.manage | Change store details | business_name timezone business_day_start_time currency country language tax_registration_number state_code business_address business_phone instagram_handle billing_type service_model tables_required pos_home_view pos_floor_layout tax_registered bill_show_name bill_show_address bill_show_phone bill_show_tax_id bill_show_tax_breakdown bill_show_customer_name bill_show_customer_phone bill_show_table_number bill_show_large_order_number bill_show_staff_name bill_merge_identical_items bill_delivery_show_customer_phone_always receipt_logo receipt_logo_raster bill_show_logo currency_display number_digits calendar country_selected
read | GET settings/card_transaction_id_required | settings.view/payments.take/orders.create/bills.read | Whether card payments need a reference
read | GET settings/charges | settings.view/orders.create/bills.discount.apply | Service, packing and delivery charges
approve | PUT settings/charges | settings.manage | Change service, packing and delivery charges | charges
read | GET settings/cloud | cloud.manage | Cloud connection settings
approve | PUT settings/cloud | cloud.manage | Change the cloud connection | cloud_server_url cloud_store_id cloud_sync_enabled cloud_reports_enabled cloud_command_polling_enabled
read | GET settings/cloud-backup | database.manage/google-drive.manage/dropbox.manage | Which cloud backup is used
approve | PUT settings/cloud-backup | database.manage | Choose and schedule the cloud backup | enabled type daily_time interval_hours weekday change_debounce_minutes minimum_interval_minutes
read | GET settings/cloud/account | cloud.account.manage | Cloud account of this store
approve | PUT settings/cloud/account/preferences | cloud.account.manage | Change email preferences of the cloud account | product_updates marketing
read | GET settings/cloud/delete-data/status | cloud.account.manage | State of a cloud data deletion request
write | POST settings/cloud/test | cloud.manage | Test the cloud connection
read | GET settings/customer-display | settings.view/orders.read/orders.create | Customer order display settings
approve | PUT settings/customer-display | settings.manage | Change the customer order display | statuses order_types refresh_seconds show_updated
read | GET settings/discount | settings.view | Discount limits
approve | PUT settings/discount | settings.manage | Change discount limits | discount_max_percentage discount_max_amount discount_mode discount_requires_approval
read | GET settings/dropbox | dropbox.manage | Dropbox backup settings
approve | PUT settings/dropbox | dropbox.manage | Change Dropbox backup settings | enabled retention_count warning_acknowledged
write | POST settings/dropbox/backup-now | dropbox.manage | Back up to Dropbox now | warning_acknowledged
screen | DELETE settings/dropbox/backups | dropbox.manage | Delete a backup in Dropbox | path
read | GET settings/dropbox/backups | dropbox.manage | Backups in Dropbox |  | limit cursor
read | GET settings/dropbox/jobs/:jobId | dropbox.manage | State of a Dropbox backup job
write | POST settings/dropbox/jobs/:jobId/cancel | dropbox.manage | Stop a Dropbox backup job
screen | POST settings/dropbox/restore | dropbox.manage | Restore a backup from Dropbox | confirmation path expected_sha256
read | GET settings/google-drive | google-drive.manage | Google Drive backup settings
approve | PUT settings/google-drive | google-drive.manage | Change Google Drive backup settings | frequency retention_count destination_folder_id warning_acknowledged
write | POST settings/google-drive/backup-now | google-drive.manage | Back up to Google Drive now | warning_acknowledged
read | GET settings/google-drive/backups | google-drive.manage | Backups in Google Drive |  | limit cursor
read | GET settings/google-drive/destinations | google-drive.manage | Google Drive backup folders
approve | POST settings/google-drive/destinations | google-drive.manage | Create a Google Drive backup folder
read | GET settings/google-drive/jobs/:jobId | google-drive.manage | State of a Google Drive backup job
write | POST settings/google-drive/jobs/:jobId/cancel | google-drive.manage | Stop a Google Drive backup job
read | GET settings/google-drive/qr-menu | catalog.manage/google-drive.manage | Online QR menu state
approve | POST settings/google-drive/qr-menu/generate | catalog.manage/google-drive.manage | Generate the online QR menu | html pageSize preferences
approve | PUT settings/google-drive/qr-menu/preferences | catalog.manage/google-drive.manage | Change the look of the QR menu | template pageSize includeDescriptions includeModifiers includePhotos includeOutOfStock includeInactive includeHidden
approve | PUT settings/google-drive/qr-menu/sharing | catalog.manage/google-drive.manage | Share or stop sharing the QR menu | enabled
approve | POST settings/google-drive/qr-menu/upload | catalog.manage/google-drive.manage | Upload a QR menu file | mimeType fileName data
screen | POST settings/google-drive/restore | google-drive.manage | Restore a backup from Google Drive | confirmation file_id expected_sha256
read | GET settings/kds | settings.view/kitchen.use | Kitchen screen settings
approve | PUT settings/kds | settings.manage/kitchen.use | Change the default kitchen view | kds_default_view
read | GET settings/loyalty | settings.view | Loyalty settings
approve | PUT settings/loyalty | settings.manage | Change loyalty settings | loyalty_enabled global_cashback_percent
read | GET settings/offline-mode | settings.view | Whether Offline mode is on
approve | PUT settings/offline-mode | offline-mode.manage | Turn Offline mode on or off | offline_mode
read | GET settings/order-numbering | settings.view | Order and invoice numbering
approve | PUT settings/order-numbering | settings.manage | Change order and invoice numbering | order_number_prefix order_number_include_date order_number_reset_daily invoice_number_prefix invoice_number_include_period invoice_number_reset_period invoice_financial_year_start_month invoice_financial_year_start_day
read | GET settings/order-types | settings.view/orders.create/orders.status.update | Order types offered and the default one
approve | PUT settings/order-types | settings.manage | Choose the order types offered and the default one | enabled default
read | GET settings/orders_layout | settings.view/orders.read/orders.create | Layout of the orders page
read | GET settings/item-notes | settings.view/orders.read/orders.create | Where staff can type an item note
read | GET settings/pos-sort | settings.view/orders.read/orders.create | Sort order of the sales screen
read | GET settings/printing | printers.manage/settings.view | Printing settings
approve | PUT settings/printing | printers.manage | Change printing settings | cash_drawer_pulse_enabled cash_drawer_pulse_methods printer_trim_decimals bill_show_name bill_show_address bill_show_phone bill_show_tax_id bill_show_tax_breakdown bill_show_customer_name bill_show_customer_phone bill_show_table_number bill_delivery_show_customer_phone_always bill_show_logo bill_show_large_order_number bill_merge_identical_items bill_show_staff_name kot_show_staff_name auto_print_kot printer_arabic_shaping bill_language_policy kot_language_policy z_report_language_policy
read | GET settings/refunds | settings.view | Refund policy
approve | PUT settings/refunds | settings.manage | Change the refund policy | refund_manager_enabled refund_manager_window
read | GET settings/scheduled_orders_enabled | settings.view/orders.read/orders.create | Whether scheduled orders are on
read | GET settings/tax | settings.view | Tax registration settings
approve | PUT settings/tax | tax-configuration.manage | Change tax registration settings | tax_registered tax_registration_number state_code tax_scheme country
read | GET sounds | settings.view | List notification sounds and their use
approve | DELETE sounds/:id | settings.manage | Delete a notification sound |  | confirm
read | GET sounds/alerts | settings.view | Recent sound alerts |  | after
approve | PUT sounds/config | settings.manage | Choose which sound plays when | config
read | GET staff | staff.view | List staff |  | role active
approve | POST staff | staff.operational.manage/staff.privileged.manage | Add a staff member; the password is typed in the app | name email role station_ids
read | GET staff/:id | staff.view | Get one staff member
approve | PUT staff/:id | staff.operational.manage/staff.privileged.manage | Change a staff member; passwords and PINs are changed in the app | name email role is_active
approve | POST staff/:id/deactivate | staff.operational.manage/staff.privileged.manage | Deactivate a staff member
approve | POST staff/:id/reactivate | staff.operational.manage/staff.privileged.manage | Reactivate a staff member
read | GET staff/approvers | staff.view/pos.use/orders.read/orders.create/orders.status.update/orders.discount.apply/orders.item.void/orders.item.cancel/payments.take/bills.discount.apply/refunds.initiate/refunds.view | Staff who can approve with a PIN
read | GET whatsapp/automation | whatsapp.use | Automatic WhatsApp messages
approve | PUT whatsapp/automation | whatsapp.manage | Change automatic WhatsApp messages | rules
approve | POST whatsapp/automation/broadcast | whatsapp.manage | Send a WhatsApp message to many customers | template_id min_visits inactive_days min_points limit
approve | POST whatsapp/automation/run-sweep | whatsapp.manage | Send due automatic WhatsApp messages now
read | GET whatsapp/blocklist | whatsapp.manage | Numbers that get no WhatsApp messages
approve | POST whatsapp/blocklist | whatsapp.manage | Stop WhatsApp messages to a number | phone_e164 reason
approve | DELETE whatsapp/blocklist/:phone | whatsapp.manage | Allow WhatsApp messages to a number again
read | GET whatsapp/inbox | whatsapp.manage | Received WhatsApp messages |  | limit offset
approve | POST whatsapp/inbox/:messageId/reply | whatsapp.manage | Reply to a WhatsApp message | body
read | GET whatsapp/messages | whatsapp.use | Sent WhatsApp messages |  | limit offset direction status phone bill_id
approve | POST whatsapp/messages/:messageId/retry | whatsapp.use | Send a failed WhatsApp message again
approve | POST whatsapp/send | whatsapp.use | Send a WhatsApp message to a customer | bill_id phone_e164 body kind
approve | POST whatsapp/settings | whatsapp.manage | Change which received WhatsApp messages are kept | filterGroups
read | GET whatsapp/status | whatsapp.use | WhatsApp connection state
`;
