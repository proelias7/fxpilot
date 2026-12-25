import { FPS, Fps } from "./api";
import { Icon, Tool } from "./Icon";

type Props = {
  fps: Fps;
  onFps: (fps: Fps) => void;
  textures: boolean;
  onTextures: (on: boolean) => void;
  onClose: () => void;
};

/** O que vale para todos os players de uma vez. Empurra o preview para baixo: por cima dele, a janela encaixada a cobriria. */
export default function Settings({ fps, onFps, textures, onTextures, onClose }: Props) {
  return (
    <section className="settings" aria-label="Settings" onKeyDown={(e) => e.key === "Escape" && onClose()}>
      <div className="settings-list">
        <div className="setting">
          <div>
            <h2>FPS limit</h2>
            <p>Every player in the Emulator, scripts included. 30 uses less CPU.</p>
          </div>
          <div className="seg" role="group" aria-label="FPS limit">
            {FPS.map((n) => (
              <Tool key={n} label={`${n} FPS`} pressed={fps === n} onClick={() => onFps(n)}>
                {n}
              </Tool>
            ))}
          </div>
        </div>
        <div className="setting">
          <div>
            <h2>Map textures</h2>
            <p>Off, the maps of your resources load faster, as shapes only.</p>
          </div>
          <div className="seg" role="group" aria-label="Map textures">
            <Tool label="Map textures on" pressed={textures} onClick={() => onTextures(true)}>
              On
            </Tool>
            <Tool label="Map textures off" pressed={!textures} onClick={() => onTextures(false)}>
              Off
            </Tool>
          </div>
        </div>
      </div>
      <Tool label="Close settings" onClick={onClose}>
        <Icon name="remove" />
      </Tool>
    </section>
  );
}
