/** One operation per line: class | method and path | permissions | summary | body fields | query fields. */
export const SALES_OPERATIONS = `
read | GET bills | bills.read | List bills |  | archived number status order_id customer_id today per_page limit offset
read | GET bills/:id | bills.read | Get one bill with its payments
screen | POST bills/:id/discount | bills.discount.apply | Discount a bill | type value reason replace_coupon
screen | PATCH bills/:id/charges | bills.discount.apply | Waive or apply a charge on a bill | charge_id waived applied
write | POST bills/:id/markPrinted | bills.print | Record that a bill was printed
screen | POST bills/:id/payment | payments.take | Take a payment for a bill | customer_id amount
screen | POST bills/:id/payments | payments.take | Take several payments for a bill | payments customer_id
screen | PATCH bills/:id/payments/:index/method | payments.take | Correct the method of a recorded payment | method payment_method_id transaction_id reason amount
write | POST bills/:id/print | printing.execute | Print a bill | print_type
read | GET bills/:id/print-history | bills.read | When a bill was printed
read | GET bills/:id/retention | bills.delete+bills.read | What removing a bill would affect
screen | POST bills/:id/retention | bills.delete+bills.read | Archive or remove a bill | action confirmation deactivateCustomer reversePoints
write | POST bills/:id/split-check | bills.generate | Split a bill into several checks | checks
approve | POST bills/:id/undo-split | bills.generate | Merge unpaid split checks back into one bill
write | POST bills/generate | bills.generate | Create the bill for an order | order_id
read | GET bills/order/:orderId | bills.read | Get the bill of an order
screen | POST cash-closures | cash.day-close | Close the business day | business_date opening_float_cents counted_cash_cents notes
screen | POST cash-closures/:id/print | printing.execute | Print a day or shift closing report | isReprint
read | GET cash-closures/movements | cash.movements.manage | Cash paid in and out of the drawer |  | business_date
screen | POST cash-closures/movements | cash.movements.manage | Record cash paid in or out | business_date movement_type amount_cents reason cash_session_id
screen | POST cash-closures/movements/:id/void | cash.movements.void | Void a cash movement | reason
screen | POST cash-sessions/:id/close | cash.shifts.close | Close a cash shift | counted_cash_cents notes
read | GET cash-sessions/current | cash.shifts.view | The open cash shift |  | session_id user_id
read | GET cash-sessions/current/close-preview | cash.shifts.close | Expected cash if the shift closed now |  | session_id
read | GET cash-sessions/open | cash.shifts.view | All open cash shifts
screen | POST cash-sessions/open | cash.shifts.open | Open a cash shift | opening_float_cents
read | GET cash-variances | cash.variance.review | Shifts that closed over or short |  | staff_id reviewed limit offset from to
screen | POST cash-variances/:closureId/review | cash.variance.review | Mark a cash variance as reviewed | note
read | GET cash-variances/count | cash.variance.review | Number of variances waiting for review
read | GET cash-variances/policy | cash.shifts.close/cash.variance.review | Tolerance shown when closing a shift
read | GET cash-variances/settings | cash.variance.review | Cash variance settings
approve | PUT cash-variances/settings | cash.variance.review | Change the cash variance tolerance and notice | tolerance_cents shift_notice
read | GET channel-orders | channel-orders.manage | Online and QR orders waiting for a decision |  | status
read | GET channel-orders/:id | channel-orders.manage | Get one online order
write | POST channel-orders/:id/accept | channel-orders.manage | Accept an online order | edits
screen | POST channel-orders/:id/payment/confirm | channel-orders.manage | Confirm that an online order was paid
screen | POST channel-orders/:id/payment/decline | channel-orders.manage | Decline an online order's payment
screen | POST channel-orders/:id/reject | channel-orders.manage | Reject an online order | reason note
read | GET channel-orders/assists | channel-orders.manage | Tables asking for a waiter or the bill
write | POST channel-orders/assists/:id/resolve | channel-orders.manage | Mark a table request as handled
approve | PUT channel-orders/pause | channel-orders.manage | Pause or resume online ordering | paused
read | GET channel-orders/settings | channel-orders.manage/settings.view/settings.manage | Online ordering settings
approve | PUT channel-orders/settings | settings.manage | Change how online orders are accepted | acceptance_mode auto_accept_types expiry_minutes paused
write | POST channel-orders/simulate | channel-orders.manage | Create a test online order | order_type
read | GET channel-orders/summary | channel-orders.manage | Counts of waiting online orders and table requests
read | GET coupons | coupons.manage | List coupons with their use
write | POST coupons | coupons.manage | Create a coupon | name discount_type value max_discount min_subtotal starts_on ends_on total_limit per_customer_limit is_active shared code
approve | DELETE coupons/:id | coupons.manage | Delete a coupon, or end one that was used
write | PUT coupons/:id | coupons.manage | Change a coupon | name discount_type value max_discount min_subtotal starts_on ends_on total_limit per_customer_limit is_active
read | GET coupons/:id/codes | coupons.manage | List the codes of a coupon
write | POST coupons/:id/codes | coupons.manage | Issue coupon codes to customers, phone numbers or in bulk | customer_ids phones count
approve | DELETE coupons/:id/codes/:codeId | coupons.manage | Withdraw a coupon code
read | POST coupons/available | coupons.redeem | Coupons a customer can use on an amount | customer_id phone subtotal order_id
read | POST coupons/quote | coupons.redeem | Check a code and its discount without using it | code customer_id phone subtotal
read | GET coupons/report | coupons.manage/reports.view | Coupon use in a period |  | from to
read | GET coupons/status | coupons.redeem | Whether any coupon can be used now
read | GET drive-through/config | orders.create/orders.status.update | Drive-through settings
approve | PUT drive-through/config | settings.manage | Change drive-through settings | print_plate show_plate required_fields alert_minutes
read | GET drive-through/orders/:id | orders.read | Drive-through details of an order
write | POST drive-through/orders/:id/arrived | orders.create/orders.status.update | Mark a car as arrived
write | POST drive-through/orders/:id/handed-off | orders.create/orders.status.update | Mark a drive-through order as handed over
read | GET drive-through/queue | orders.read | Cars waiting now
read | GET drive-through/stats | orders.create/orders.status.update | Drive-through speed in a period |  | from to
read | GET expenses | expenses.view | List expenses |  | status from to category_id currency limit cursor
write | POST expenses | expenses.view+expenses.manage | Record an expense | currency_code category_id description amount_minor incurred_on payee notes
read | GET expenses/:id | expenses.view | Get one expense with its payments |  | payments_limit payments_cursor
screen | POST expenses/:id/payments | expenses.view+expenses.pay | Record a payment of an expense | method currency_code amount_minor reference
screen | POST expenses/:id/payments/:paymentId/reverse | expenses.view+expenses.reverse | Reverse an expense payment | reason
screen | POST expenses/:id/replace | expenses.view+expenses.manage | Correct an expense by replacing it | reason currency_code category_id description amount_minor incurred_on payee notes
screen | POST expenses/:id/void | expenses.view+expenses.manage | Void an expense | reason
read | GET expenses/categories | expenses.view | List expense categories |  | include_inactive
write | POST expenses/categories | expenses.view+expenses.manage | Create an expense category | name is_active
write | PATCH expenses/categories/:id | expenses.view+expenses.manage | Change an expense category | name is_active
read | GET expenses/context | expenses.view | Currency and defaults for a new expense
read | GET expenses/summary | expenses.view | Expense totals |  | status from to category_id currency limit cursor
read | GET held-orders | held-orders.manage | List held orders
write | POST held-orders | held-orders.manage | Hold an unsent order | tableId items customerId guestCount orderNotes waivedChargeIds optedInChargeIds
approve | DELETE held-orders/:tableId | held-orders.manage | Delete the held order of a table |  | heldOrderId
write | PATCH kds/items/:id/status | kitchen.use+kitchen.status.update | Move a kitchen item to another stage | status expected_status
read | GET kds/orders | kitchen.use | Orders on the kitchen screen |  | station_id
read | GET kitchen-tickets/unprinted | printing.execute | Kitchen tickets that did not print
write | POST kitchen-tickets/unprinted/:id/dismiss | printing.execute | Dismiss a missed kitchen ticket
write | POST kitchen-tickets/unprinted/:id/print | printing.execute | Print a missed kitchen ticket
read | GET kitchen/orders | kitchen.use | Orders the kitchen is preparing
write | PATCH order-items/:id/status | kitchen.status.update | Change the kitchen stage of an order item | status expected_status
read | GET orders | orders.read | List orders |  | view board_status type status search today start_date end_date table_id before_id per_page
write | POST orders | orders.create | Create an order; prices and tax are calculated by FloCafe | table_id customer_id type guest_count special_instructions packaging_charge delivery_charge service_charge items online_platform external_order_id delivery_address expected_payment_method expected_payment_method_id delivery_note waived_charge_ids opted_in_charge_ids dispatch_policy checkout_stage scheduled_for drive_through
read | GET orders/:id | orders.read | Get one order with its items
write | PATCH orders/:id/convert-to-takeaway | orders.create | Turn a dine-in order into takeaway
screen | DELETE orders/:id/coupon | coupons.redeem | Take a coupon off an order
read | GET orders/:id/coupon | coupons.redeem | Coupon used on an order
screen | POST orders/:id/coupon | coupons.redeem | Use a coupon on an order | code phone replace_discount
write | PATCH orders/:id/customer | orders.customer.update | Set the customer of an order | customer_id
screen | PATCH orders/:id/discount | orders.discount.apply | Discount an order | discount_type discount_value discount_reason replace_coupon
screen | POST orders/:id/discount | orders.discount.apply | Discount an order | discount_type discount_value discount_reason replace_coupon
write | POST orders/:id/items | orders.create | Add items to an open order | items special_instructions split_bill_id
screen | PATCH orders/:id/items/:itemId/discount | orders.discount.apply | Discount an order line | discount_type discount_value
screen | POST orders/:id/items/:itemId/discount | orders.discount.apply | Discount an order line | discount_type discount_value
screen | PATCH orders/:id/items/:itemId/price | orders.item.price_override | Override the price of an order line | price reason
write | POST orders/:id/release | orders.create/orders.status.update | Send a waiting order to the kitchen
write | PATCH orders/:id/schedule | orders.create/orders.status.update | Change when an order is due | scheduled_for
write | PATCH orders/:id/status | orders.status.update | Change the status of an order; cancelling is finished on screen | status reason free_table
screen | PATCH orders/:orderId/items/:itemId/cancel | orders.item.cancel/orders.item.void | Cancel or void an order line | reason
write | PATCH orders/:orderId/items/:itemId/edit | orders.item.edit | Change the quantity or item of an order line | quantity replacement reason expected_edit_version
write | PATCH orders/:orderId/items/:itemId/restore | orders.item.restore | Bring back a cancelled order line
read | GET orders/awaiting-payment | orders.read | Orders waiting to be paid |  | limit search cursor
read | GET orders/by-ticket/:ticket | orders.read | Find an order by its ticket number |  | by
read | GET orders/scheduled | orders.read | Orders scheduled for later |  | limit cursor
read | GET partners | settings.manage | Delivery partners and their state
approve | DELETE partners/:provider | settings.manage | Disconnect a delivery partner
approve | PUT partners/:provider/capabilities | settings.manage | Choose what a partner connection may do | inboundOrders orderStatusPush menuSync availabilitySync outboundDispatch quote tracking cancel proofOfDelivery settlementData
write | POST partners/:provider/menu/sync | settings.manage | Send the menu to a partner
write | POST partners/:provider/poll | settings.manage | Fetch new orders from a partner
write | POST partners/availability | orders.status.update | Mark a product in or out of stock at partners | product_id in_stock
screen | POST partners/deliveries/:id/cancel | orders.status.update | Cancel a delivery
read | GET partners/dispatch-settings | orders.read | Delivery dispatch settings
approve | PUT partners/dispatch-settings | settings.manage | Change delivery dispatch settings | policy auto_dispatch_unpaid default_provider fallback_provider
read | GET partners/mappings/pending | orders.read | Partner orders with items that match no product |  | provider
approve | POST partners/mappings/pending/:id/discard | orders.status.update | Discard a held partner order
write | POST partners/mappings/pending/:id/resolve | orders.status.update | Match partner items to products | mappings
read | GET partners/mappings/pending/suggestions | orders.read | Suggested products for unmatched partner items |  | provider
write | POST partners/mock/simulate-order | settings.manage | Create a test partner order | unmapped
read | GET partners/offline | orders.read | Partners that are not answering
read | GET partners/orders/:id/deliveries | orders.read | Deliveries of an order
write | POST partners/orders/:id/dispatch | orders.status.update | Send an order out for delivery | provider customer_fee_minor
read | GET partners/orders/:id/meta | orders.read | Partner details of an order
read | GET partners/orders/:id/money | reports.view | What a partner order earned
screen | PUT partners/orders/:id/money | settings.manage | Correct what a partner order earned | commission_minor delivery_cost_minor rider_cash_returned_minor payout_expected_minor
read | GET partners/orders/:id/quotes | orders.read | Delivery prices for an order
read | GET partners/orders/:id/rider-cash | cash.movements.manage | Cash a rider owes for an order
screen | PUT partners/orders/:id/rider-cash | cash.movements.manage | Record cash returned by a rider | amount_minor
read | GET partners/queue | settings.manage | Updates waiting to be sent to partners
approve | DELETE partners/queue/:provider | settings.manage | Discard waiting updates to a partner
write | POST partners/queue/:provider/retry | settings.manage | Send waiting partner updates again
read | GET refunds | refunds.view | List refunds |  | bill_id limit offset
screen | POST refunds | refunds.initiate | Refund a bill | bill_id order_item_id amount reason method shift_id
read | GET table-qr | settings.view/settings.manage | Table QR codes and ordering page settings, without the table links
approve | PUT table-qr/:id/enabled | settings.manage | Turn a table QR code on or off | enabled
approve | DELETE table-qr/design | settings.manage | Return to the standard QR code look
approve | PUT table-qr/design | settings.manage | Change the look of printed QR codes | logo accent size error_level language direction
approve | POST table-qr/print | settings.manage+printing.execute | Print table QR codes | paper_width printer_id design ids
approve | POST table-qr/rotate | settings.manage | Replace table QR codes, ending the printed ones | target
approve | PUT table-qr/site | settings.manage | Change what customers can do from a table QR code | mode pay_note call_waiter request_bill counter_ordering ask_name ask_phone
read | GET tables | tables.view | List tables and their status |  | status floor section kitchen_station_id active include_items
write | POST tables | tables.manage | Create a table | number name capacity floor section position_x position_y kitchen_station_id shape
read | GET tables/:id | tables.view | Get one table
write | PUT tables/:id | tables.manage | Change a table | number name capacity floor section position_x position_y kitchen_station_id shape
write | POST tables/:id/deactivate | tables.manage | Deactivate a table
write | POST tables/:id/move-order | tables.orders.move | Move an order to another table | target_table_id order_id
write | POST tables/:id/transfer-items | tables.orders.move | Move items to another table | target_table_id order_id items
write | POST tables/:id/reactivate | tables.manage | Reactivate a table
write | PATCH tables/:id/status | tables.manage | Change the status of a table | status reservation_customer_id
write | POST tables/bulk | tables.manage | Create many tables; use dry_run first | prefix separator start end exclude floor capacity shape expected dry_run
write | POST tables/bulk-update | tables.manage | Change floor, seats or shape of many tables | ids floor capacity shape
approve | DELETE tables/floors/:name | tables.manage | Delete a floor
write | PATCH tables/floors/:name | tables.manage | Rename a floor | newName
write | PATCH tables/positions | tables.manage | Move tables on the floor plan | positions
`;
