import { useMediaQuery } from "../../hooks/useMediaQuery";
import { memo, useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ArrowBackRoundedIcon, CheckRoundedIcon, PlayArrowRoundedIcon } from "@nodetool-ai/ui/icons";
import Logo from "../Logo";
import {
  BORDER_RADIUS,
  EditorButton,
  PageHeader,
  Text,
  VideoPlayer
} from "../ui_primitives";
import useGlobalChatStore from "../../stores/GlobalChatStore";
import { useNotificationStore } from "../../stores/NotificationStore";
import { creationProjectId, useWorkspaceTabsStore } from "../../stores/WorkspaceTabsStore";
import { openPageTab } from "../workspace/openPageTab";
import { useGuidedFlowStarters } from "../workspace/useGuidedFlowStarters";
import { TutorialCard } from "./TutorialCard";
import { TUTORIALS, getTutorial } from "./tutorialsData";
import { resolveStaticMediaUri } from "../../utils/resolveMediaUri";
import "./TutorialsPage.css";

const TutorialsPage: React.FC = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const stacked = useMediaQuery((theme) => theme.breakpoints.down("md"));
  const bodyRef = useRef<HTMLDivElement>(null);
  const { starters } = useGuidedFlowStarters();
  const createNewThread = useGlobalChatStore((state) => state.createNewThread);
  const openTab = useWorkspaceTabsStore((state) => state.openTab);
  const addNotification = useNotificationStore(
    (state) => state.addNotification
  );

  const active = getTutorial(params.get("id"));

  // The videos stream from the docs site, so none is requested until someone
  // asks for one — the poster ships with the app and carries the stage. Keyed
  // by id so switching tutorials returns to the poster.
  const [startedId, setStartedId] = useState<string | null>(null);
  const started = startedId === active.id;
  const start = useCallback(() => setStartedId(active.id), [active.id]);
  const [openingTask, setOpeningTask] = useState(false);

  const openTask = useCallback(async () => {
    const launch = active.launch;
    if (!launch) {
      navigate("/workspace");
      return;
    }

    setOpeningTask(true);
    try {
      const projectId = creationProjectId();
      if (launch.kind === "guided-flow") {
        const starter = starters.find((entry) => entry.id === launch.flow);
        if (!starter) {
          throw new Error(
            t("pass3_41.tutorialsPage.errors.missingStarter", {
              flow: launch.flow
            })
          );
        }
        // A failed start has shown its toast; stay on the tutorial.
        if (await starter.start(projectId)) {
          navigate("/workspace");
        }
      } else if (launch.kind === "chat") {
        const threadId = await createNewThread(undefined, undefined, {
          projectId
        });
        openTab({
          type: "chat",
          ref: threadId,
          mode: "view",
          title: t("pass3_41.tutorialsPage.newChatTitle"),
          projectId
        });
        navigate("/workspace");
      } else {
        openPageTab("examples");
      }
    } catch (error) {
      // A guided start reports its own failure. The chat thread and a
      // missing starter would otherwise fail without a word.
      addNotification({
        type: "error",
        alert: true,
        content: t("pass3_41.tutorialsPage.errors.openTask", {
          error: error instanceof Error ? error.message : String(error)
        })
      });
    } finally {
      setOpeningTask(false);
    }
  }, [
    active.launch,
    addNotification,
    createNewThread,
    navigate,
    openTab,
    starters,
    t
  ]);

  const select = useCallback(
    (id: string) => {
      setParams({ id }, { replace: true });
      // Stacked, the list sits below the player — bring the player back up.
      if (stacked) {
        bodyRef.current?.scrollTo?.({ top: 0, behavior: "smooth" });
      }
    },
    [setParams, stacked]
  );

  return (
    <div className="page-enter nt-tutorials-page">
      <PageHeader
        variant="bar"
        icon={
          <Logo small width="26px" height="26px" fontSize="1em" borderRadius={BORDER_RADIUS.sm} />
        }
        title={t("pass3_41.tutorialsPage.title")}
        subtitle={t("pass3_41.tutorialsPage.subtitle")}
        hideSubtitleOnMobile
        actions={
          <EditorButton
            variant="text"
            color="inherit"
            startIcon={<ArrowBackRoundedIcon />}
            onClick={() => navigate("/workspace")}
          >
            {t("pass3_41.tutorialsPage.workspace")}
          </EditorButton>
        }
      />

      <div className="tut-body" ref={bodyRef}>
        <aside className="tut-sidebar">
          <span className="sidebar-label">
            {t("pass3_41.tutorialsPage.tutorialCount", {
              count: TUTORIALS.length
            })}
          </span>
          {TUTORIALS.map((tutorial) => (
            <TutorialCard
              key={tutorial.id}
              tutorial={tutorial}
              active={tutorial.id === active.id}
              compact={stacked}
              onClick={select}
            />
          ))}
        </aside>

        <main className="tut-main">
          <div className="stage">
            <div className="tut-player">
              <VideoPlayer
                key={active.id}
                src={
                  started
                    ? resolveStaticMediaUri(active.video) ?? undefined
                    : undefined
                }
                poster={resolveStaticMediaUri(active.poster) ?? undefined}
                autoplay={started}
                muted
                label={active.title}
              />
              {!started && (
                <button
                  type="button"
                  className="tut-play"
                  onClick={start}
                  aria-label={t("pass3_41.tutorialsPage.playVideo", {
                    title: active.title
                  })}
                >
                  <PlayArrowRoundedIcon />
                </button>
              )}
            </div>

            <div className="tut-meta">
              <span className="pill" style={{ background: active.accent }}>
                {active.level}
              </span>
              <span className="dur">{active.durationLabel}</span>
            </div>

            <Text component="h2" size="big" className="tut-title">
              {active.title}
            </Text>
            <p className="tut-desc">{active.description}</p>

            <section className="tut-learn">
              <Text component="h2" size="normal" weight={600}>
                {t("pass3_41.tutorialsPage.whatYoullLearn")}
              </Text>
              <ul>
                {active.learn.map((point) => (
                  <li key={point}>
                    <CheckRoundedIcon />
                    {point}
                  </li>
                ))}
              </ul>
            </section>

            {active.startingState && active.task && active.result && (
              <section className="tut-task" aria-labelledby="tut-task-heading">
                <Text component="h2" id="tut-task-heading" size="normal" weight={600}>
                  {t("pass3_41.tutorialsPage.tryItYourself")}
                </Text>
                <div className="tut-task-grid">
                  <div>
                    <Text component="h3" size="small" weight={600}>
                      {t("pass3_41.tutorialsPage.startHere")}
                    </Text>
                    <p>{active.startingState}</p>
                  </div>
                  <div>
                    <Text component="h3" size="small" weight={600}>
                      {t("pass3_41.tutorialsPage.yourTask")}
                    </Text>
                    <p>{active.task}</p>
                  </div>
                  <div>
                    <Text component="h3" size="small" weight={600}>
                      {t("pass3_41.tutorialsPage.checkTheResult")}
                    </Text>
                    <p>{active.result}</p>
                  </div>
                </div>
              </section>
            )}

            <div className="tut-cta">
              {active.launch ? (
                <EditorButton
                  variant="contained"
                  onClick={() => void openTask()}
                  disabled={openingTask}
                  aria-busy={openingTask}
                >
                  {openingTask
                    ? t("pass3_41.tutorialsPage.openingTask")
                    : t("pass3_41.tutorialsPage.openTask")}
                </EditorButton>
              ) : (
                <EditorButton variant="contained" onClick={() => navigate("/workspace")}>
                  {t("pass3_41.tutorialsPage.startBuilding")}
                </EditorButton>
              )}
              <EditorButton variant="outlined" onClick={() => openPageTab("examples")}>
                {t("pass3_41.tutorialsPage.browseExamples")}
              </EditorButton>
            </div>
          </div>
        </main>
      </div>
    </div>
  );
};

export default memo(TutorialsPage);
