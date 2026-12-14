import { Component, signal } from '@angular/core';
import pkg from '../../../package.json';

const repo = 'https://github.com/Soft2-Labs/kdiag';
const pages = 'https://kdiag.soft2.ai';

interface Install {
  id: string;
  label: string;
  note: string;
  /** Optional link at the end of the note. */
  link?: { text: string; href: string };
  command: string;
}

@Component({
  selector: 'app-root',
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App {
  protected readonly version = pkg.version;
  protected readonly description = pkg.description;
  protected readonly repo = repo;

  protected readonly installs: Install[] = [
    {
      id: 'krew',
      label: 'krew',
      note: 'kubectl plugin · Linux, macOS, Windows',
      command: ['kubectl krew index add soft2 https://github.com/Soft2-Labs/krew-index.git', 'kubectl krew install soft2/kdiag'].join('\n'),
    },
    { id: 'npm', label: 'npm', note: 'Needs Node.js 22 or newer', command: 'npm install -g @soft2labs/kdiag' },
    {
      id: 'apt',
      label: 'apt',
      note: 'Debian, Ubuntu · includes its own Node.js',
      command: [
        'sudo install -d -m 0755 /etc/apt/keyrings',
        `curl -fsSL ${pages}/gpg.key | sudo gpg --dearmor -o /etc/apt/keyrings/kdiag.gpg`,
        `echo "deb [signed-by=/etc/apt/keyrings/kdiag.gpg] ${pages}/deb ./" | sudo tee /etc/apt/sources.list.d/kdiag.list`,
        'sudo apt update && sudo apt install kdiag',
      ].join('\n'),
    },
    {
      id: 'dnf',
      label: 'dnf',
      note: 'Fedora, RHEL, Rocky, AlmaLinux · includes its own Node.js',
      command: [`sudo curl -fsSLo /etc/yum.repos.d/kdiag.repo ${pages}/kdiag.repo`, 'sudo dnf install kdiag'].join(
        '\n',
      ),
    },
    {
      id: 'download',
      label: 'download',
      note: 'Linux, macOS · nothing else to install ·',
      link: { text: 'Windows and all files', href: `${repo}/releases/latest` },
      // Picks the archive for this system: linux or darwin, x64 or arm64.
      command: [
        `v=${pkg.version}; t=$(uname -s | tr A-Z a-z)-$(uname -m | sed 's/x86_64/x64/;s/aarch64/arm64/')`,
        `curl -fsSL ${repo}/releases/download/v$v/kdiag-$v-$t.tar.gz | tar -xz`,
        'sudo install kdiag-$v-$t/kdiag /usr/local/bin/',
      ].join('\n'),
    },
  ];

  protected readonly features = [
    { title: 'From the pod’s own network', text: 'An ephemeral container joins the pod, so you see what it sees, NetworkPolicies included.' },
    { title: 'Checked for you', text: 'Services in the namespace, cluster DNS and API, other namespaces, the internet: each says why it fails.' },
    { title: 'Tools at hand', text: 'curl, dig, nc, ping, wget and more, typed in the same screen. Nothing left behind when you quit.' },
  ];

  protected readonly selected = signal(this.installs[0]);
  protected readonly copied = signal(false);
  private copyTimer?: ReturnType<typeof setTimeout>;

  protected select(install: Install): void {
    this.selected.set(install);
    this.copied.set(false);
  }

  protected async copy(): Promise<void> {
    await navigator.clipboard.writeText(this.selected().command);
    this.copied.set(true);
    clearTimeout(this.copyTimer);
    this.copyTimer = setTimeout(() => this.copied.set(false), 1600);
  }
}
