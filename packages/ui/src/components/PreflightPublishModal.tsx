import React, { useEffect, useMemo, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {
  AlertTriangle,
  CheckCircle2,
  FileCode2,
  FolderOutput,
  Info,
  Sparkles,
  X,
  XCircle,
} from 'lucide-react';
import { runPreflightCheck, type DeckProject, type Diagnostic, type PreflightReport } from '@deckstage/project';

export interface PreflightPublishModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  project: DeckProject;
  publishing: boolean;
  publishStatus?: string;
  onJumpToIssue: (diag: Diagnostic) => void;
  onOptimizeVideo?: (assetId: string) => void;
  inspectDelivery?: (project: DeckProject) => Promise<PreflightReport>;
  onPublishOfflineBundle: () => void;
  onPublishLightHtml: () => void;
  onPublishWebBundle: (format:'directory'|'zip') => void;
}

export const PreflightPublishModal: React.FC<PreflightPublishModalProps> = ({
  open,
  onOpenChange,
  project,
  publishing,
  publishStatus,
  onJumpToIssue,
  onOptimizeVideo,
  inspectDelivery,
  onPublishOfflineBundle,
  onPublishLightHtml,
  onPublishWebBundle,
}) => {
  const [verified, setVerified] = useState<{ project: DeckProject; report: PreflightReport }>();
  const [error, setError] = useState<string>();
  const [retry, setRetry] = useState(0);
  const local = useMemo(() => runPreflightCheck(project), [project]);
  const current = verified?.project === project ? verified.report : undefined;
  const report = current ?? local;
  const checking = !!inspectDelivery && !current;
  useEffect(() => {
    setVerified(undefined);
    setError(undefined);
    if (!open || !inspectDelivery) return;
    let active = true;
    void inspectDelivery(project).then(result => {
      if (active) setVerified({ project, report: result });
    }).catch(e => { if (active) setError(String(e)); });
    return () => { active = false; };
  }, [open, project, inspectDelivery, retry]);

  const videoAssets = useMemo(() => {
    const list: Array<{ assetId: string; partPath: string; sizeMB: string; optimized: boolean }> = [];
    for (const src of Object.values(project.sources)) {
      for (const asset of Object.values(src.assets)) {
        if (asset.mimeType.startsWith('video/')) {
          list.push({
            assetId: asset.assetId,
            partPath: asset.partPath,
            sizeMB: (asset.uncompressedSize / 1024 / 1024).toFixed(1),
            optimized: Boolean(asset.optimizedFilePath),
          });
        }
      }
    }
    return list;
  }, [project.sources]);

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="ds-dialog-overlay" />
        <Dialog.Content className="ds-dialog-content ds-glass" style={{overflowY:'auto'}}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <Dialog.Title style={{ margin: 0, fontSize: 16, fontWeight: 600 }}>
              发布前检查与离线交付
            </Dialog.Title>
            <Dialog.Close asChild>
              <button type="button" className="ds-btn ds-btn-ghost ds-btn-icon">
                <X size={16} />
              </button>
            </Dialog.Close>
          </div>

          {/* Summary Pills */}
          <div style={{ display: 'flex', gap: 10 }}>
            <div className="ds-elevated" style={{ flex: 1, padding: 10, borderRadius: 10 }}>
              <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>阻断错误</div>
              <div
                className="tabular-nums"
                style={{
                  fontSize: 20,
                  fontWeight: 700,
                  color: report.blockingCount > 0 ? 'var(--series-6)' : 'var(--series-2)',
                }}
              >
                {report.blockingCount}
              </div>
            </div>
            <div className="ds-elevated" style={{ flex: 1, padding: 10, borderRadius: 10 }}>
              <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>兼容警告</div>
              <div
                className="tabular-nums"
                style={{
                  fontSize: 20,
                  fontWeight: 700,
                  color: report.warningCount > 0 ? 'var(--series-5)' : 'var(--text-primary)',
                }}
              >
                {report.warningCount}
              </div>
            </div>
            <div className="ds-elevated" style={{ flex: 1, padding: 10, borderRadius: 10 }}>
              <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>视频资产</div>
              <div className="tabular-nums" style={{ fontSize: 20, fontWeight: 700 }}>
                {report.totalMediaVideos}
              </div>
            </div>
          </div>

          <div style={{ fontSize: 13, lineHeight: 1.5 }}>
            完整目录包含原 PPT，可能含隐藏页、备注、未选素材和个人信息。分享前请核对。
            {inspectDelivery && <button type="button" className="ds-btn" disabled={publishing || (checking && !error)}
              onClick={() => setRetry(n => n + 1)}>重新检查</button>}
          </div>
          {/* Diagnostics List */}
          <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
            {checking ? <span>{error || '正在核对原稿和原流摘要，抽验音视频首、中、尾并检查字体…'}</span> : report.diagnostics.length === 0 ? (
              <div
                className="ds-elevated"
                style={{
                  padding: 14,
                  borderRadius: 10,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  color: 'var(--series-2)',
                }}
              >
                <CheckCircle2 size={18} />
                <span>未发现阻断问题，可直接发布离线演示包。</span>
              </div>
            ) : (
              report.diagnostics.map((d) => (
                <button
                  key={d.id}
                  type="button"
                  className="ds-elevated"
                  onClick={() => {
                    onJumpToIssue(d);
                    onOpenChange(false);
                  }}
                  style={{
                    padding: '9px 12px',
                    borderRadius: 8,
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 8,
                    textAlign: 'left',
                    cursor: 'pointer',
                  }}
                >
                  {d.severity === 'error' ? (
                    <XCircle size={16} color="var(--series-6)" style={{ flexShrink: 0, marginTop: 2 }} />
                  ) : d.severity === 'warning' ? (
                    <AlertTriangle size={16} color="var(--series-5)" style={{ flexShrink: 0, marginTop: 2 }} />
                  ) : (
                    <Info size={16} color="var(--series-4)" style={{ flexShrink: 0, marginTop: 2 }} />
                  )}
                  <span style={{ fontSize: 13, color: 'var(--text-primary)' }}>
                    {d.sceneId && project.scenes[d.sceneId]?.clonedFromSceneId &&
                      (project.mainOrder.includes(d.sceneId) ? '主流程第 ' + (project.mainOrder.indexOf(d.sceneId) + 1) + ' 页副本 · ' : '副本 · ')}
                    {d.message}
                  </span>
                </button>
              ))
            )}

            {/* On-Demand Video Optimization */}
            {videoAssets.length > 0 && onOptimizeVideo && (
              <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div className="ds-inspector-title">按需优化视频（默认使用原视频，掉帧时再生成 H.264 副本）</div>
                {videoAssets.map((v) => (
                  <div
                    key={v.assetId}
                    className="ds-elevated"
                    style={{
                      padding: '8px 10px',
                      borderRadius: 8,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                    }}
                  >
                    <div style={{ fontSize: 12 }}>
                      <div style={{ fontWeight: 600 }}>{v.partPath}</div>
                      <div className="tabular-nums" style={{ color: 'var(--text-tertiary)' }}>
                        原体积 {v.sizeMB} MB {v.optimized ? '· 已选用优化副本' : ''}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="ds-btn"
                      disabled={publishing}
                      onClick={() => onOptimizeVideo(v.assetId)}
                    >
                      <Sparkles size={13} />
                      {v.optimized ? '重新优化' : '生成优化副本'}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {publishStatus && (
            <div role="status" style={{ fontSize: 12, color: 'var(--series-4)', whiteSpace:'pre-line',
              maxHeight:100, overflow:'auto', overflowWrap:'anywhere' }}>{publishStatus}</div>
          )}

          <div style={{display:'grid',gap:8}}>
            <strong>离线网页 · Edge / Chrome</strong>
            <span style={{fontSize:12,color:'var(--text-secondary)'}}>导出时单独检查可达页面。保留原始素材，排除隐藏页、备注和 PPTX。带视频请用目录或 ZIP，解压后双击「开始放映.html」。</span>
            <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
            <button
              type="button"
              className="ds-btn"
              disabled={publishing}
              title="仅限无视频且成品不超过 8 MiB 的轻稿"
              onClick={onPublishLightHtml}
            >
              <FileCode2 size={15} />
              导出轻稿单 HTML
            </button>
            <button type="button" className="ds-btn" disabled={publishing} onClick={()=>onPublishWebBundle('directory')}>
              <FolderOutput size={15} />导出网页目录
            </button>
            <button type="button" className="ds-btn ds-btn-primary" disabled={publishing} onClick={()=>onPublishWebBundle('zip')}>
              导出网页 ZIP
            </button>
            </div>
          </div>
          <div style={{ display: 'flex',alignItems:'center',justifyContent:'space-between',gap:8,flexWrap:'wrap' }}>
            <span style={{fontSize:12}}>桌面完整包包含原 PPTX、备注和未选素材</span>
            <button
              type="button"
              className="ds-btn ds-btn-primary"
              disabled={checking || publishing || report.blockingCount > 0}
              onClick={onPublishOfflineBundle}
            >
              <FolderOutput size={15} />
              {publishing ? '正在打包…' : '发布离线演示目录（含开始放映.exe）'}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
