import { useEffect, useState } from 'react'
import { ArrowLeft, Check, Copy, ExternalLink, LoaderCircle, Smartphone } from 'lucide-react'
import { QRCodeSVG } from 'qrcode.react'
import { Button } from '../../components/ui/button.jsx'
import { Tabs, TabList, Tab, TabPanel } from '../../components/ui/segmented-tabs.jsx'
import { platformHost } from '../../host/platform.js'

function GithubLink({ page }) {
  const [failed, setFailed] = useState(false)
  async function open() {
    try {
      await platformHost().links.openExternal(page)
      setFailed(false)
    } catch {
      setFailed(true)
    }
  }
  return (
    <div>
      <Button variant="outline" size="sm" onClick={open}>
        GitHub <ExternalLink />
      </Button>
      {failed && <p role="alert">无法打开浏览器，请重试。</p>}
    </div>
  )
}

function PackageView({ item }) {
  const [feedback, setFeedback] = useState('')
  useEffect(() => {
    if (feedback !== 'copied') return
    const timer = setTimeout(() => setFeedback(''), 2200)
    return () => clearTimeout(timer)
  }, [feedback])
  async function copy() {
    try {
      await platformHost().clipboard.writeText(item.url)
      setFeedback('copied')
    } catch {
      setFeedback('failed')
    }
  }
  const copied = feedback === 'copied'
  return (
    <div className="android-package">
      <h3>数字小祥 · Android {item.version}</h3>
      <div className="device-qr">
        <QRCodeSVG
          title="Android 安装包下载二维码"
          value={item.url}
          size={184}
          marginSize={4}
          level="M"
        />
      </div>
      <p>使用手机浏览器扫码下载{item.beta ? '测试版' : '稳定版'} APK</p>
      <div className="flex items-start justify-center gap-2">
        <Button variant="outline" size="sm" onClick={copy}>
          {copied ? <Check /> : <Copy />} {copied ? '已复制' : '复制链接'}
        </Button>
        <GithubLink page={item.page} />
      </div>
      {feedback === 'failed' && <p role="alert">复制失败，请重试或直接扫码下载。</p>}
      <p className="android-pair-hint">安装后，返回「连接设备」，用手机客户端扫描配对码。</p>
    </div>
  )
}

function Packages({ items }) {
  if (items.length === 1) return <PackageView item={items[0]} />
  return (
    <Tabs defaultValue={items[0].version} className="grid justify-items-center gap-4">
      <TabList aria-label="下载版本">
        {items.map((item) => (
          <Tab key={item.version} value={item.version}>
            {item.beta ? '测试版' : '稳定版'}
          </Tab>
        ))}
      </TabList>
      {items.map((item) => (
        <TabPanel key={item.version} value={item.version}>
          <PackageView item={item} />
        </TabPanel>
      ))}
    </Tabs>
  )
}

function DownloadContent({ retry }) {
  const [result, setResult] = useState(null)
  useEffect(() => {
    let active = true
    platformHost()
      .localAdministration.androidDownloads()
      .then(
        (data) => {
          if (active) setResult(data)
        },
        () => {
          if (active) setResult({ packages: [], problem: true })
        }
      )
    return () => {
      active = false
    }
  }, [])
  if (!result)
    return (
      <div className="android-download-status" role="status">
        <LoaderCircle className="motion-safe:animate-spin text-primary" />
        正在获取 Android 版本…
      </div>
    )
  const { packages: items, problem, releases } = result
  if (!items.length)
    return (
      <div className="android-download-status">
        <Smartphone className="size-8 text-primary" />
        <p role="status">
          {problem ? '暂时无法获取可信的下载链接，请稍后重试。' : 'Android 版暂未发布。'}
        </p>
        <div className="flex items-start justify-center gap-2">
          <Button size="sm" onClick={retry}>
            重试
          </Button>
          {releases && <GithubLink page={releases} />}
        </div>
      </div>
    )
  return (
    <>
      <Packages items={items} />
      {problem && (
        <p role="status">
          部分渠道暂时不可用。
          <Button variant="link" size="xs" onClick={retry}>
            重试
          </Button>
        </p>
      )}
    </>
  )
}

/** @param {{onBack:()=>void}} props 返回原来的设备页。 @returns {import('react').ReactElement} 独立于配对邀请的公开下载入口。 */
export function AndroidDownload({ onBack }) {
  const [attempt, setAttempt] = useState(0)
  return (
    <section className="android-download">
      <header>
        <Button
          variant="ghost"
          size="icon"
          aria-label="返回连接设备"
          data-dialog-focus
          onClick={onBack}
        >
          <ArrowLeft />
        </Button>
        <h2>下载手机客户端</h2>
      </header>
      <DownloadContent key={attempt} retry={() => setAttempt(attempt + 1)} />
    </section>
  )
}
