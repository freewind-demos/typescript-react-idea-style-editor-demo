// src/components/KeymapModal.tsx
// 快捷键配置弹窗：支持配置“跳转选中修饰键”以及全部命令的物理按键录制、清除、冲突标注与恢复默认

import React from 'react'
import {
  COMMAND_META_MAP,
  EDITOR_COMMANDS,
  formatKeyBinding,
  formatSelectionModifier,
} from '../keymap/keymapModels'
import { findConflictingCommands, KeymapMap } from '../keymap/keymapStore'
import { COMMAND_GROUPS, EditorCommandId, KeyModifier } from '../types/editor'

// 快捷键设置弹窗组件属性
export interface KeymapModalProps {
  bindings: KeymapMap
  selectionModifier: KeyModifier | null
  recordingCommand: EditorCommandId | null
  recordingSelectionModifier: boolean
  onStartRecording: (commandId: EditorCommandId) => void
  onCancelRecording: () => void
  onStartRecordingSelectionModifier: () => void
  onCancelRecordingSelectionModifier: () => void
  onClearSelectionModifier: () => void
  onClearBinding: (commandId: EditorCommandId) => void
  onResetDefaults: () => void
  onClose: () => void
}

export const KeymapModal: React.FC<KeymapModalProps> = ({
  bindings,
  selectionModifier,
  recordingCommand,
  recordingSelectionModifier,
  onStartRecording,
  onCancelRecording,
  onStartRecordingSelectionModifier,
  onCancelRecordingSelectionModifier,
  onClearSelectionModifier,
  onClearBinding,
  onResetDefaults,
  onClose,
}) => {
  return (
    <div
      className="idea-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="快捷键设置"
      onMouseDown={(e) => {
        // 点击遮罩层空白处关闭弹窗
        if (e.target === e.currentTarget) {
          onClose()
        }
      }}
    >
      <div className="idea-modal">
        <div className="idea-modal-header">
          <h2 className="idea-modal-title">快捷键设置</h2>
          <div className="idea-modal-actions">
            <button type="button" className="idea-btn" onClick={onResetDefaults}>
              恢复默认
            </button>
            <button type="button" className="idea-btn idea-btn-primary" onClick={onClose}>
              完成
            </button>
          </div>
        </div>

        <div className="idea-modal-body">
          {/* 通用修饰键：控制所有光标跳转快捷键按住该修饰键时是否同时选中 */}
          <div className="idea-keymap-group">
            <div className="idea-keymap-group-title">通用修饰键</div>

            <div className="idea-keymap-row">
              <span className="idea-keymap-name">跳转时同时选中</span>

              <div className="idea-spacer" />

              <span
                className={`idea-key-pill ${recordingSelectionModifier ? 'is-recording' : ''} ${
                  !selectionModifier && !recordingSelectionModifier ? 'is-empty' : ''
                }`}
              >
                {recordingSelectionModifier
                  ? '请按下修饰键...'
                  : selectionModifier
                    ? formatSelectionModifier(selectionModifier)
                    : '未设置'}
              </span>

              <button
                type="button"
                className="idea-btn idea-btn-fixed"
                onClick={() =>
                  recordingSelectionModifier
                    ? onCancelRecordingSelectionModifier()
                    : onStartRecordingSelectionModifier()
                }
              >
                {recordingSelectionModifier ? '取消' : selectionModifier ? '修改' : '录制'}
              </button>

              <button
                type="button"
                className="idea-btn"
                disabled={!selectionModifier}
                onClick={onClearSelectionModifier}
              >
                清除
              </button>
            </div>
          </div>

          {COMMAND_GROUPS.map((group) => {
            const groupCommands = EDITOR_COMMANDS.filter((cmd) => cmd.group === group)
            return (
              <div key={group} className="idea-keymap-group">
                <div className="idea-keymap-group-title">{group}</div>

                {groupCommands.map((cmd) => {
                  const binding = bindings[cmd.id]
                  const conflicts = findConflictingCommands(bindings, cmd.id)
                  const isRecording = recordingCommand === cmd.id
                  const conflictTooltip = conflicts.map((id) => COMMAND_META_MAP[id].title).join('、')

                  return (
                    <div key={cmd.id} className="idea-keymap-row">
                      <span className="idea-keymap-name">{cmd.title}</span>

                      {conflicts.length > 0 && (
                        <span className="idea-conflict-badge" title={`与 ${conflictTooltip} 冲突`}>
                          ⚠ 冲突
                        </span>
                      )}

                      <div className="idea-spacer" />

                      <span
                        className={`idea-key-pill ${isRecording ? 'is-recording' : ''} ${
                          !binding && !isRecording ? 'is-empty' : ''
                        }`}
                      >
                        {isRecording ? '请按下新组合键...' : binding ? formatKeyBinding(binding) : '未设置'}
                      </span>

                      <button
                        type="button"
                        className="idea-btn idea-btn-fixed"
                        onClick={() => (isRecording ? onCancelRecording() : onStartRecording(cmd.id))}
                      >
                        {isRecording ? '取消' : binding ? '修改' : '录制'}
                      </button>

                      <button
                        type="button"
                        className="idea-btn"
                        disabled={!binding}
                        onClick={() => onClearBinding(cmd.id)}
                      >
                        清除
                      </button>
                    </div>
                  )
                })}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
