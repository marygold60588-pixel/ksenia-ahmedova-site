import { useCallback, useRef, useState } from "react";
import { assetUrl } from "@/lib/asset";
import { metrikaGoals, reachGoal } from "@/lib/metrika";

type WelcomeVideoProps = {
  title: string;
  paragraphs: string[];
  name: string;
  specialties: string;
  experience: string;
  src: string;
  poster: string;
};

export default function WelcomeVideo({
  title,
  paragraphs,
  name,
  specialties,
  experience,
  src,
  poster,
}: WelcomeVideoProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const startedRef = useRef(false);
  const completedRef = useRef(false);

  const onPlay = useCallback(() => {
    setPlaying(true);
    if (!startedRef.current) {
      startedRef.current = true;
      reachGoal(metrikaGoals.welcomeVideoStart);
    }
  }, []);

  const onEnded = useCallback(() => {
    if (!completedRef.current) {
      completedRef.current = true;
      reachGoal(metrikaGoals.welcomeVideoComplete);
    }
  }, []);

  const startPlayback = useCallback(async () => {
    const el = videoRef.current;
    if (!el) return;
    el.load();
    try {
      await el.play();
    } catch {
      setPlaying(true);
    }
  }, []);

  return (
    <div className="expert-welcome">
      <div className="expert-welcome-copy">
        <h3 className="expert-welcome-title">{title}</h3>
        {paragraphs.map((text) => (
          <p key={text} className="expert-welcome-lead">
            {text}
          </p>
        ))}
        <div className="expert-welcome-sign">
          <p className="expert-welcome-name">{name}</p>
          <p className="expert-welcome-role">{specialties}</p>
          <p className="expert-welcome-years">{experience}</p>
        </div>
      </div>
      <div className="expert-welcome-player">
        <div className={`welcome-video${playing ? " is-playing" : ""}`}>
          <video
            ref={videoRef}
            className="welcome-video__media"
            controls={playing}
            playsInline
            preload="none"
            poster={assetUrl(poster)}
            onPlay={onPlay}
            onEnded={onEnded}
          >
            <source src={assetUrl(src)} type="video/mp4" />
          </video>
          {!playing ? (
            <button
              type="button"
              className="welcome-video__play"
              onClick={() => void startPlayback()}
              aria-label="Воспроизвести видеовизитку"
            >
              <span className="welcome-video__play-mark" aria-hidden="true" />
              <span className="welcome-video__caption">Обо мне и моём подходе</span>
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
