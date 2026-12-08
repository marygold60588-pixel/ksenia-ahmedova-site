import { metrikaGoals, reachGoal } from "@/lib/metrika";
import { trackPracticeEvent, type PracticeId } from "@/lib/practice-events";

const CONSULT_HREF = "https://t.me/ksenia_akhmedova_bot?start=practice";

const COPY =
  "Если во время практики вы заметили, как часто отказываетесь от собственных чувств и желаний, и хотите разобраться, почему этот сценарий повторяется, приглашаю вас на индивидуальную консультацию";

const GOAL_BY_SOURCE = {
  kogda_govoryat_net: metrikaGoals.practiceConsultClickKogda,
  self_refusal: metrikaGoals.practiceConsultClickSelfRefusal,
} as const;

type Props = {
  practiceId: PracticeId;
  /** Metrika / analytics source tag, unique per practice page. */
  source: keyof typeof GOAL_BY_SOURCE;
  className?: string;
};

export default function PracticeConsultCta({ practiceId, source, className }: Props) {
  const onClick = () => {
    reachGoal(GOAL_BY_SOURCE[source]);
    void trackPracticeEvent(practiceId, "consult_click");
  };

  return (
    <section className={className || "practice-consult-cta"} aria-labelledby={`practice-consult-${source}`}>
      <h2 id={`practice-consult-${source}`}>Когда хочется разобрать это глубже</h2>
      <p>{COPY}</p>
      <a
        className="btn btn-solid"
        href={CONSULT_HREF}
        target="_blank"
        rel="noopener noreferrer"
        onClick={onClick}
      >
        Записаться на консультацию
      </a>
    </section>
  );
}
