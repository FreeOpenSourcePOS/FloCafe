/** One operation per line: class | method and path | permissions | summary | body fields | query fields. */
export const MENU_OPERATIONS = `
read | GET addon-groups | catalog.view | List add-on groups and their options |  | include_inactive
write | POST addon-groups | catalog.manage | Create an add-on group, optionally with its options | name description is_required min_selection max_selection allow_multiple_quantities sort_order is_active addons
write | POST addon-groups/:groupId/addons | catalog.manage | Add an option to an add-on group | name price tax_category_id tax_behavior inherit_parent_tax_category max_quantity is_active sort_order track_inventory stock_quantity low_stock_threshold
approve | DELETE addon-groups/:groupId/addons/:addonId | catalog.manage | Delete an add-on option
write | PUT addon-groups/:groupId/addons/:addonId | catalog.manage | Change an add-on option | name price tax_category_id tax_behavior inherit_parent_tax_category max_quantity is_active sort_order track_inventory stock_quantity low_stock_threshold
approve | DELETE addon-groups/:id | catalog.manage | Delete an add-on group
read | GET addon-groups/:id | catalog.view | Get one add-on group
write | PUT addon-groups/:id | catalog.manage | Change an add-on group | name description is_required min_selection max_selection allow_multiple_quantities sort_order is_active addons
read | GET categories | catalog.view | List menu categories |  | active root parent_id for_sale
write | POST categories | catalog.manage | Create a menu category | name description parent_id sort_order is_active color icon addon_group_ids
approve | DELETE categories/:id | catalog.manage | Delete a menu category |  | action reassign_to
read | GET categories/:id | catalog.view | Get one menu category
write | PUT categories/:id | catalog.manage | Change a menu category | name description parent_id sort_order is_active color icon addon_group_ids
write | POST categories/reorder | catalog.manage | Change the order of menu categories | parent_id category_ids
read | GET crm/lookup | customers.view | Find a customer by exact phone number |  | phone country_code
read | GET customers | customers.view | List customers |  | search sort order per_page filter
write | POST customers | customers.create | Create a customer | phone name email address notes country_code
read | GET customers-search | customers.view | Search customers by name, phone or email |  | q
read | GET customers/:id | customers.view | Get one customer with recent orders
write | PUT customers/:id | customers.edit | Change a customer's contact details | phone name email address notes country_code
read | GET customers/:id/profile | customers.view | Birthday, preferences and vehicles of a customer
write | PUT customers/:id/profile | customers.edit | Change a customer's birthday, preferences or consent | birthday anniversary nickname dietary_note marketing_consent marketing_consent_channel
read | GET customers/:id/top-items | customers.view | What a customer orders most
write | POST customers/:id/vehicles | customers.edit | Add a vehicle to a customer | plate make model colour nickname is_default
approve | DELETE customers/:id/vehicles/:vehicleId | customers.edit | Remove a customer's vehicle
read | GET customers/:id/wallet | customers.view | Loyalty balance and history of a customer
approve | DELETE customers/admin/cleanup | customers.cleanup | Delete unused customer records
approve | POST customers/admin/repair-phones | customers.maintenance | Rewrite stored phone numbers in the standard format
read | GET customers/alerts | customers.view | Customer records that need attention
read | GET customers/birthday-perk | customers.view | Birthday reward settings
approve | PUT customers/birthday-perk | settings.manage | Change the birthday reward | multiplier
read | GET customers/birthdays | customers.view | Customers with a birthday soon |  | days
write | POST customers/import-csv | customers.create | Import customers from CSV text | csv
read | GET customers/vehicles/lookup | customers.view | Find a customer by number plate |  | q
read | GET inventory-csv/batches | catalog.import-export | List supply and recipe imports
approve | POST inventory-csv/batches/:id/undo | catalog.import-export | Undo a supply or recipe import
read | GET inventory-csv/export/:type | catalog.import-export | Export supplies or recipes as CSV
write | POST inventory-csv/import/recipes | catalog.import-export | Import recipes from CSV text; use dryRun first | mode createMissingSupplies csv dryRun reviewToken
write | POST inventory-csv/import/supplies | catalog.import-export | Import supplies from CSV text; use dryRun first | csv dryRun reviewToken
read | GET inventory-csv/template/:type | catalog.import-export | CSV template for supplies or recipes
read | GET inventory/movements | inventory.view | Stock history of products and add-ons |  | product_id addon_id reference_type reference_id movement_type before_id per_page
read | GET menu-csv/export/addons | catalog.import-export | Export add-ons as CSV
read | GET menu-csv/export/categories | catalog.import-export | Export categories as CSV
read | GET menu-csv/export/products | catalog.import-export | Export products as CSV
write | POST menu-csv/import/addons | catalog.import-export | Import add-ons from CSV text | csv
write | POST menu-csv/import/categories | catalog.import-export | Import categories from CSV text | csv
write | POST menu-csv/import/products | catalog.import-export | Import products from CSV text; use mode preview, then confirm | csv mode categoryChanges reviewToken
read | GET menu-csv/template/:type | catalog.import-export | CSV template for a menu import
read | GET products | catalog.view | List or search products |  | include_inactive_variants active category_id search barcode low_stock for_sale
write | POST products | catalog.manage | Create a product | category_id name sku barcode description price cost_price sale_unit allow_fractional_quantity requires_kitchen weight_precision inventory_product_id inventory_deduction_quantity tax_category_id tax_behavior track_inventory stock_quantity low_stock_threshold is_active image_url sort_order cb_percent tags dietary_tags variants addon_group_ids reason
approve | DELETE products/:id | catalog.manage | Delete a product
read | GET products/:id | catalog.view | Get one product with variants and add-ons |  | include_inactive_variants
write | PUT products/:id | catalog.manage | Change a product, including its price | category_id name sku barcode description price cost_price sale_unit allow_fractional_quantity requires_kitchen weight_precision inventory_product_id inventory_deduction_quantity tax_category_id tax_behavior track_inventory stock_quantity low_stock_threshold is_active image_url sort_order cb_percent tags dietary_tags variants addon_group_ids reason
write | POST products/:id/stock | inventory.manage | Set, add or remove stock of a product | action quantity variant_id reason
approve | POST products/loyalty/apply-global-rate | catalog.manage | Set the store cashback rate on all products
read | GET products/loyalty/global-rate-candidates | catalog.manage | Products that would follow the store cashback rate
read | GET recipes | supplies.manage | List recipes
approve | DELETE recipes/product/:productId | supplies.manage | Delete the recipe of a product
read | GET recipes/product/:productId | supplies.manage | Get the recipe of a product
write | PUT recipes/product/:productId | supplies.manage | Create or replace the recipe of a product | yield_quantity is_active items
read | GET removal/:entity/:id | catalog.manage/supplies.manage/tables.manage/kitchen.stations.manage/settings.manage/printers.manage/payment-methods.manage/expenses.manage/customers.cleanup/staff.operational.manage/staff.privileged.manage/customers.edit | What removing a record would affect
approve | POST removal/:entity/:id | catalog.manage/supplies.manage/tables.manage/kitchen.stations.manage/settings.manage/printers.manage/payment-methods.manage/expenses.manage/customers.cleanup/staff.operational.manage/staff.privileged.manage/customers.edit | Delete, archive, restore or anonymize a record | action resolve target_id confirmation reason
read | GET removal/:entity/archived | catalog.manage/supplies.manage/tables.manage/kitchen.stations.manage/settings.manage/printers.manage/payment-methods.manage/expenses.manage/customers.cleanup/staff.operational.manage/staff.privileged.manage/customers.edit | List archived records
approve | POST removal/:entity/bulk | catalog.manage/supplies.manage/tables.manage/kitchen.stations.manage/settings.manage/printers.manage/payment-methods.manage/expenses.manage/customers.cleanup/staff.operational.manage/staff.privileged.manage/customers.edit | Delete or archive many records | action ids import_batch_id confirmation resolve reason
read | GET removal/catalog/clear | catalog.manage | What clearing the menu would remove
approve | POST removal/catalog/clear | catalog.manage | Remove the whole menu | confirmation
read | GET removal/customer/import-batches | customers.cleanup | Customer imports that can be undone
read | GET supplies | supplies.manage | List supplies and their stock |  | include_inactive low_stock search
write | POST supplies | supplies.manage | Create a supply | name base_unit stock_quantity low_stock_threshold unit_cost unit_cost_unit is_active
approve | DELETE supplies/:id | supplies.manage | Delete a supply
read | GET supplies/:id | supplies.manage | Get one supply
write | PUT supplies/:id | supplies.manage | Change a supply | name is_active low_stock_threshold unit_cost unit_cost_unit
read | GET supplies/:id/details | supplies.manage | Use, cost and history of a supply
write | POST supplies/:id/movements | supplies.manage | Record supply received, counted, used or wasted | movement_type quantity unit unit_cost total_cost reason
read | GET supplies/movements | supplies.manage | Stock history of supplies |  | supply_id movement_type search before_id per_page
read | GET tax-packs | tax-packs.view-test | Installed tax packs
read | GET tax-packs/:packId | tax-packs.view-test | Get one tax pack
approve | POST tax-packs/:packId/rollback | tax-packs.manage | Go back to the previous tax pack version
approve | POST tax-packs/:packId/versions/:versionId/activate | tax-packs.manage | Use a tax pack version | acknowledge_community_disclaimer
approve | POST tax-packs/:packId/versions/:versionId/reinstall | tax-packs.manage | Reinstall a tax pack version
read | GET tax-packs/audit | tax-packs.view-test | History of tax changes |  | limit
read | GET tax-packs/catalog | tax-packs.view-test | Tax packs that can be installed
approve | POST tax-packs/catalog/install | tax-packs.manage | Install a tax pack | pack_id version
approve | POST tax-packs/ensure-country | tax-configuration.manage | Install the tax pack of a country | country acknowledge_community_disclaimer
approve | POST tax-packs/manual-config | tax-packs.manage | Set tax rates by hand | override categories defaultProductCategoryTempId packagingCategoryTempId deliveryCategoryTempId serviceChargeCategoryTempId inclusive
approve | POST tax-packs/overrides | tax-packs.manage | Set the tax category of a product or category | entity_type entity_id category_id
approve | DELETE tax-packs/overrides/:overrideId | tax-packs.manage | Remove a tax category override
approve | PUT tax-packs/overrides/:overrideId | tax-packs.manage | Change a tax category override | entity_type entity_id category_id
read | POST tax-packs/test-calculation | tax-packs.view-test | Calculate tax on an amount | category_id amount tax_behavior
read | GET tax-packs/updates | tax-packs.view-test | Tax pack updates
read | GET tax/categories | tax-packs.view-test | Tax categories for products
read | POST tax/preview | pos.use/orders.create/kitchen.use | Calculate the total and tax of a cart | items customer_id packaging_charge delivery_charge service_charge discount_type discount_value online_platform order_type waived_charge_ids opted_in_charge_ids
`;
