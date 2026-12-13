# Media buyer guide

For people with a **media buyer** login. You run ad traffic (Facebook and others), send it through a tracking link, and
watch clicks, sales and cost in one place. This guide covers what you do every day. Setting things up that only an admin
can do (domains, bot lists, users, settings, sources, payout rules) is listed at the end under "Ask your admin".

If a screen looks different from what is written here, tell your admin.

## Your details (the admin fills this in before sending)

| | |
| --- | --- |
| Panel address | `https://__________________` |
| Tracking domain (the start of every link you use in ads) | `https://__________________` |
| Your login (email) | `__________________` |
| Temporary password | Sent to you separately. You must change it at your first login. |
| Revenue and profit visible to you | Yes / No |
| Facebook ad account linked to you | `__________________` |

## 1. What you can and cannot see

- You see **only your own campaigns** and their clicks, conversions, reports and logs. Other buyers' data is invisible.
- **Revenue, profit and ROI** show only if the admin switched it on for your login. Without it you see clicks, leads and
  sales counts, not money.
- **Offers** and landings are shared. You can use any offer in your campaigns; you see its name, but you can open the URL
  only for offers you created, and edit only those.
- **Sources** and **payout rules** you can view, not change.
- Your password: **My password** in the menu. You must change the temporary one at first login.

## 2. The idea in one picture

```
Your ad  →  https://<tracking domain>/<alias>  →  click saved, you get a subid  →  redirect to the offer
Later the CRM / network reports the result:  /<key>/postback?subid=…&status=sale   →  conversion saved
Reports show clicks, sales and cost per campaign, country, ad set, and so on.
```

The **subid** (12 letters and digits) ties a click to its sale. The offer's URL must carry it so the sale can come back.

## 3. Step by step: your first campaign

1. **Check the offer exists** (Offers). If not, **New offer**: a name, and the destination URL with `{subid}` in it, for
   example `https://offer.example.com/?s={subid}`. Ask the admin which parameter the CRM or network expects the subid in.
2. **Campaigns → New campaign.**
   - **Name:** something you will recognise, like `FB-India-Summer`.
   - **Domain and alias:** the alias is the end of your link, e.g. `fb-in-1`. Letters, digits, `-` and `_`.
   - **Offer:** the offer visitors go to (it becomes the default flow).
   - **Source:** the traffic source, if the admin has set one up for you.
   - **Cost mode** (see section 5).
   - **Status:** keep **Active**. **Paused** makes the link answer 404.
3. **Copy the tracking link** from the campaigns list.
4. **Test before spending money:** open the link on your phone. You should land on the offer page. Then open
   **Click log**: your visit should be the top row. Check the country, device and subid.
5. **Use the link in your ad.** Add the parameters your source needs (section 4).

## 4. Putting parameters in the link

Anything after `?` in your link is saved with the click. For example:

`https://track.example.com/fb-in-1?adset_id={{adset.id}}&creative={{ad.name}}&fbclid=…`

- A parameter becomes a **report field** only if it is **mapped**. Mapping is set on the source, and you can add your own
  in the campaign's **Mapping override** (for example `adset_id` → `adset_id`, `creative` → `creative_id`, `sub1` →
  `sub_id_1`).
- Parameters that are not mapped are still saved and can be used as placeholders, but not as report columns.
- Use **sub_id_1 … sub_id_30** for anything you want to group reports by.
- Keep names exactly the same in every ad. `adset_id` and `adsetid` are two different things.

## 5. Cost: how profit is calculated

Profit = confirmed revenue − cost. Pick the cost mode that matches how you pay:

| Mode | Use when | What you do |
| --- | --- | --- |
| **Affiliate payout** | You pay affiliates per conversion | Nothing. The payable payout of each conversion is the cost. |
| **Facebook ad spend** | You buy Facebook traffic | Choose the Facebook ad account, and map your ad set ID parameter to `adset_id`. Spend is imported by ad set and spread over its clicks. |
| **Manual** | Fixed cost per click, or other sources | Enter a cost per click and currency, or put `cost=` (and `currency=`) in the link. A `cost=` in the link wins. |

Changing the mode affects **new** data only. Spend arrives after the platform reports it, so the latest day or two may
change.

## 6. Routing traffic with flows

Open a campaign and look at **Flows**. A flow is a rule: "visitors who match these filters go to these targets".

- The **default** flow takes everyone nobody else matched.
- Add a **regular** flow for a filter, for example *Country is IN and Device is mobile → Offer A*. Flows are tried from the
  top; use the up and down buttons to reorder.
- A flow can send to **offers** or **landings**, split by weight (for example 70/30), redirect somewhere else, or show a 404.
- **Forced** flows come first (for instance "bots → 404").
- Use the **simulator** to try a visitor (country, device, language) and see where he would go. Do this before sending
  traffic.

## 7. Sending sales back (Facebook Conversions API)

If your campaign is on Facebook you can send leads and sales to Facebook so it optimises better:

1. In the campaign, open the Conversions API block. If your admin saved your pixel, choose it under **Saved pixel**; otherwise
   the admin fills **Pixel ID** and **token** (only admins can change these). Add a **test event code** for the test.
2. Press **Send test event** and check it in Facebook Events Manager → Test events.
3. Remove the test code. From then on, clicks that arrived with `fbclid` send their leads and sales.
4. Results are in **Facebook events**.

## 8. Reading the numbers

- **Dashboard:** today and yesterday, at a glance.
- **Reports:** pick the date range, group by (day, campaign, country, device, ad set, creative, sub ids …), and the
  columns. Save a report you use daily. Times are in India time (Asia/Kolkata).
- **Click log:** every click with country, device, whether it was a bot, and where it went. Use it to debug.
- **Conversions:** each lead and sale with its status (`lead`, `sale`, `rejected`, `trash`). A sale on hold or rejected is
  not confirmed revenue.
- **Incoming / Outgoing postbacks:** what the CRM sent us, and what we sent on. If someone says "my sale is missing", look
  here first.

Clicks flagged as bots are counted separately; do not judge a campaign on total clicks alone.

## 9. Daily routine

1. **Dashboard** and **Reports** for yesterday and today: clicks, sales, cost, profit by campaign.
2. Open the worst and best campaigns, group by ad set or creative, **pause** losing ad sets in the ad platform.
3. Glance at **Click log** for new bot patterns or an empty country.
4. If a campaign's numbers look wrong, check the **Incoming postbacks** and that the offer URL still has `{subid}`.

## 10. Housekeeping

- **Clone** a campaign to start a new test with the same flows and settings. The copy is paused; check the alias and
  turn it on.
- **Archive** a campaign you no longer run: the link stops (404), and all its data stays in reports. **Restore** brings it
  back paused.
- **Delete** only works for a campaign with no clicks (a test you made by mistake). Anything with traffic: archive it.
- Never reuse an alias of a campaign that still gets traffic from old ads.

## 11. If something goes wrong

| Problem | Check |
| --- | --- |
| Link shows 404 | Campaign status is Paused or Archived; alias typed wrongly; the campaign matched a bot or "404" flow |
| Clicks but no sales | The offer URL carries `{subid}`; the CRM sends the postback with the same subid; look at Incoming postbacks |
| Sales but no cost | Cost mode; for Facebook: the ad account and the `adset_id` mapping, and wait for the next import |
| Country empty | The server may not have the GeoLite2 files yet; ask the admin |
| Numbers differ from the ad platform | Spend lags by a day or two; clicks in the ad platform include accidental clicks the tracker never sees |
| Cannot see revenue | The admin has not switched it on for your login |

## 12. Ask your admin

Domains and SSL, bot lists, new sources and their parameter mapping, payout rules, Facebook ad account connection,
Telegram alerts, backups, new logins, and the "see revenue" switch.
