import ScrollReveal from "@/components/bits/ScrollReveal";
import { site } from "@/content";
import { metrikaGoals, reachGoal } from "@/lib/metrika";

export default function GiftLead() {
  const { giftLead } = site;

  return (
    <section className="section gift-lead" id="gift" aria-labelledby="gift-lead-title">
      <div className="gift-lead-inner">
        <div className="gift-lead-copy">
          <p className="kicker">{giftLead.kicker}</p>
          <h2 id="gift-lead-title">{giftLead.title}</h2>
          <ScrollReveal>
            <p className="section-lead">{giftLead.subtitle}</p>
          </ScrollReveal>
          <p className="gift-lead-body">{giftLead.body}</p>
          <a
            className="btn btn-solid gift-lead-cta"
            href={giftLead.href}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => reachGoal(metrikaGoals.giftClick)}
          >
            {giftLead.cta}
          </a>
          <p className="gift-lead-note">{giftLead.note}</p>
        </div>
        <div className="gift-lead-media">
          <img
            src={giftLead.cover}
            alt={giftLead.coverAlt}
            width={840}
            height={1120}
            loading="lazy"
            decoding="async"
          />
        </div>
      </div>
    </section>
  );
}
