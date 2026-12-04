/* Bill / GST calculation shared by the browser (live preview) and the server (authoritative). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BillingCalc = factory();
}(typeof self !== 'undefined' ? self : this, () => {
  const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

  // GST rate for a piece price, following the shop's settings.
  // settings: { gst_mode: 'none'|'inclusive'|'exclusive', default_rate, slab_on, slab_limit, slab_high_rate }
  function defaultRate(settings, unitPrice) {
    if (!settings || settings.gst_mode === 'none') return 0;
    const base = Number(settings.default_rate) || 0;
    if (settings.slab_on && Number(unitPrice) > Number(settings.slab_limit || 2500)) return Number(settings.slab_high_rate) || base;
    return base;
  }

  // lines: [{ qty, rate, gst_rate }]; discount: bill-level amount; interstate: IGST instead of CGST+SGST
  function compute(lines, { gst_mode = 'inclusive', discount = 0, interstate = false } = {}) {
    const gross = lines.reduce((s, l) => s + (Number(l.qty) || 0) * (Number(l.rate) || 0), 0);
    const disc = Math.min(Math.max(Number(discount) || 0, 0), gross);
    let taxable = 0; let tax = 0;
    const out = lines.map((l) => {
      const amount = (Number(l.qty) || 0) * (Number(l.rate) || 0);
      const share = gross ? amount - (disc * amount) / gross : 0; // discount spread by value
      const rate = gst_mode === 'none' ? 0 : (Number(l.gst_rate) || 0);
      let lineTaxable; let lineTax;
      if (gst_mode === 'exclusive') { lineTaxable = share; lineTax = (share * rate) / 100; } else { lineTaxable = (share * 100) / (100 + rate); lineTax = share - lineTaxable; }
      taxable += lineTaxable; tax += lineTax;
      return { ...l, amount: r2(amount), taxable: r2(lineTaxable), tax: r2(lineTax), gst_rate: rate };
    });
    const exact = taxable + tax;
    const total = Math.round(exact);
    const t = r2(tax);
    return {
      lines: out,
      gross: r2(gross),
      discount: r2(disc),
      taxable: r2(taxable),
      cgst: interstate ? 0 : r2(t / 2),
      sgst: interstate ? 0 : r2(t - r2(t / 2)),
      igst: interstate ? t : 0,
      tax: t,
      round_off: r2(total - exact),
      total,
    };
  }

  return { compute, defaultRate, r2 };
}));
