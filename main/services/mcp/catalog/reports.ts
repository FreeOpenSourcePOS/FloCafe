/** One operation per line: class | method and path | permissions | summary | body fields | query fields. */
export const REPORT_OPERATIONS = `
read | GET item-sales | reports.view | Item sales by staff or category |  | group_by start_date end_date staff_id category_id product_ids min_price search
read | GET item-sales/options | reports.view | Staff who can filter item sales
read | GET my-reports/shifts | reports.view/reports.own.view | A staff member's recent shifts |  | staff_id limit
read | GET my-reports/staff | reports.view/reports.own.view | Staff whose own report can be read
read | GET my-reports/summary | reports.view/reports.own.view | A staff member's own sales |  | staff_id from to session_id
approve | POST reports/cash-closes/:id/whatsapp | reports.view+whatsapp.use | Send a closing report by WhatsApp | phone_e164 body
approve | GET reports/customer-sales/export | reports.customer-sales.export | Export sales by customer, with contact details |  | format start_date end_date
read | GET reports/daily-invoices/export | reports.daily-sales.export | Export invoices of a day or period |  | format date from to
read | GET reports/daily-sales/export | reports.daily-sales.export | Export daily sales |  | date from to format part
approve | POST reports/daily-sales/whatsapp | reports.view+reports.daily-sales.export+whatsapp.use | Send daily sales by WhatsApp | phone_e164 date from to
read | GET reports/daily-stats | reports.view | Today's sales figures
read | GET reports/financial-summary | reports.financial.view | Profit, cost and expense summary |  | start_date end_date
read | GET reports/insights | reports.view | Trends in a period |  | start_date end_date days
read | GET reports/order-types | reports.view | Sales by order type |  | from date to
read | GET reports/partners | reports.view | Sales by delivery partner |  | from date to
read | GET reports/price-exceptions | reports.view | Orders with changed prices |  | start_date end_date shift_id
read | GET reports/recentOrders | reports.view | Recent orders for the dashboard |  | limit date start_date end_date
read | GET reports/sales | reports.view | Sales by day |  | start_date end_date
read | GET reports/summary | reports.view | Sales summary of a day |  | date
read | GET reports/tables | reports.view | Table use now
read | GET reports/tax-components | reports.view | Tax by component |  | start_date end_date
read | GET reports/topProducts | reports.view | Best-selling products |  | start_date end_date limit offset sort_by search category_id sort_dir staff_id min_price product_ids
read | GET reports/x-report | reports.view/reports.own.view | Running totals of a shift or day |  | session_id date
read | GET reports/x-report/export | reports.view/reports.own.view | Export the running totals |  | format session_id date
write | POST reports/x-report/print | printing.execute?reports.view/reports.own.view | Print the running totals |  | session_id date
read | GET reports/z-report | reports.view | Closing report of a day |  | date
read | GET reports/z-report/export | reports.view | Export the closing report of a day |  | date format
read | GET staff-reports/comparison | reports.view | Compare staff sales |  | from to
`;
