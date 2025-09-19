import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute, Router } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { DomSanitizer, SafeHtml, SafeResourceUrl, SafeUrl } from '@angular/platform-browser';
import { LocalStorageService } from '../storage/local-storage.service';
import { LocalStorageFile } from '../storage/storage.model';
import { environment } from '../../../../environments/environment';
import { AuthService } from '../../auth/services/auth.service';
import { UserRole } from '../../auth/user-management/user.service';

@Component({
  selector: 'app-file-preview-page',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div class="preview-page" *ngIf="loaded">
      <div class="header">
        <button type="button" (click)="goBack()">← Back</button>
        <h2>{{ file?.name }}</h2>
      </div>

      <div *ngIf="!file" class="not-found">
        File not found
      </div>

      <div *ngIf="file" class="content" [ngSwitch]="viewMode">
        <iframe *ngSwitchCase="'collabora'" [src]="collaboraUrl" style="border:0; width:100%; height:80vh" (load)="onIframeLoad($event)"></iframe>

        <iframe *ngSwitchCase="'excalidraw'" [src]="excalidrawUrl" style="border:0; width:100%; height:80vh"></iframe>

        <img *ngSwitchCase="'image'" [src]="safeImageUrl" alt="Image preview" />

        <div *ngSwitchCase="'markdown'" class="markdown" [innerHTML]="renderedMarkdown"></div>

        <pre *ngSwitchCase="'text'" class="text">{{ getTextContent() }}</pre>

        <iframe *ngSwitchCase="'pdf'" [src]="safeResourceUrl" style="border:0; width:100%; height:80vh"></iframe>

        <audio *ngSwitchCase="'audio'" controls [src]="safeMediaUrl"></audio>
        <video *ngSwitchCase="'video'" controls [src]="safeMediaUrl" style="max-width:100%; max-height:80vh"></video>

        <div *ngSwitchDefault class="unsupported">
          Preview not available for this file type ({{ file.mimeType }})
        </div>
      </div>
    </div>
  `,
  styles: [`
    .preview-page { padding: 16px; display: flex; flex-direction: column; gap: 16px; }
    .header { display: flex; align-items: center; gap: 12px; }
    .header h2 { margin: 0; }
    .content { border: 1px solid #eee; border-radius: 4px; padding: 12px; }
    .markdown { width: 100%; overflow: auto; }
    .text { white-space: pre-wrap; font-family: monospace; }
    .not-found, .unsupported { color: #666; }
  `]
})
export class FilePreviewPageComponent implements OnInit {
  file: LocalStorageFile | null = null;
  loaded = false;

  viewMode: 'collabora' | 'excalidraw' | 'image' | 'markdown' | 'text' | 'pdf' | 'audio' | 'video' | 'unsupported' = 'unsupported';
  collaboraUrl: SafeResourceUrl | null = null;
  excalidrawUrl: SafeResourceUrl | null = null;
  private syncTimer: any = null;
  private lastServerVersion: string | null = null;
  renderedMarkdown: SafeHtml = '' as unknown as SafeHtml;
  safeImageUrl: SafeUrl | null = null;
  safeMediaUrl: SafeUrl | null = null;
  safeResourceUrl: SafeResourceUrl | null = null;

  constructor(
    private route: ActivatedRoute,
    private router: Router,
    private http: HttpClient,
    private sanitizer: DomSanitizer,
    private storage: LocalStorageService,
    private authService: AuthService
  ) {}

  async ngOnInit() {
    const id = this.route.snapshot.paramMap.get('id');
    if (!id) {
      this.loaded = true;
      return;
    }
    const file = this.storage.getFile(id);
    this.file = file || null;

    if (!this.file) {
      this.loaded = true;
      return;
    }

    const nameLower = (this.file.name || '').toLowerCase();
    const isOffice = /(\.docx|\.doc|\.xlsx|\.xls|\.pptx|\.ppt|\.odt|\.ods|\.odp)$/i.test(nameLower);
    const isExcalidraw = /\.excalidraw$/i.test(nameLower);

    if (isOffice) {
      this.viewMode = 'collabora';
      const isViewer = this.authService.hasRole(UserRole.VIEWER);
      const mode = isViewer ? 'view' : 'edit';
      const authUser = this.authService.getAuthUser();
      const userId = encodeURIComponent(authUser?.id || 'currentUser');
      const userName = encodeURIComponent(authUser?.fullName || 'Current User');
      const url = `${environment.apiUrl}/wopi/iframe-url?filename=${encodeURIComponent(this.file.name)}&mode=${mode}&userId=${userId}&userName=${userName}`;
      // const url = `${environment.apiUrl}/wopi/launch?filename=${encodeURIComponent(this.file.name)}&mode=${mode}&userId=${userId}&userName=${userName}`
      try {
        const resp = await this.http.get<{ url: string }>(url).toPromise();
        const iframeUrl = resp?.url || '';
        console.log('Collabora iframe URL:', iframeUrl);

        this.collaboraUrl = this.sanitizer.bypassSecurityTrustResourceUrl(iframeUrl);
        // Start background sync so localStorage mirrors backend edits
        this.startWopiSync();
      } catch {
        this.viewMode = 'unsupported';
      }
      this.loaded = true;
      return;
    }

    if (isExcalidraw) {
      this.viewMode = 'excalidraw';
      const fileId = this.base64UrlEncode(this.file.name);
      const url = `http://localhost:3000/excalidraw?fileId=${encodeURIComponent(fileId)}`;
      this.excalidrawUrl = this.sanitizer.bypassSecurityTrustResourceUrl(url);
      this.loaded = true;
      return;
    }

    // Non-office: use stored content
    const contentUrl = this.file.content as string;
    this.safeImageUrl = this.sanitizer.bypassSecurityTrustUrl(contentUrl);
    this.safeMediaUrl = this.sanitizer.bypassSecurityTrustUrl(contentUrl);
    this.safeResourceUrl = this.sanitizer.bypassSecurityTrustResourceUrl(contentUrl);

    if (this.file.mimeType.startsWith('image/')) {
      this.viewMode = 'image';
    } else if (nameLower.endsWith('.md') || nameLower.endsWith('.markdown')) {
      this.viewMode = 'markdown';
      try {
        const { marked } = await import('marked');
        const text = this.getTextContent();
        const html = marked.parse(text);
        this.renderedMarkdown = this.sanitizer.bypassSecurityTrustHtml(html as string);
      } catch {
        this.viewMode = 'text';
      }
    } else if (this.file.mimeType.startsWith('text/') || nameLower.endsWith('.txt') || nameLower.endsWith('.csv') || nameLower.endsWith('.log')) {
      this.viewMode = 'text';
    } else if (nameLower.endsWith('.pdf') || this.file.mimeType === 'application/pdf') {
      this.viewMode = 'pdf';
    } else if (this.file.mimeType.startsWith('audio/')) {
      this.viewMode = 'audio';
    } else if (this.file.mimeType.startsWith('video/')) {
      this.viewMode = 'video';
    } else {
      this.viewMode = 'unsupported';
    }

    this.loaded = true;
  }

  getTextContent(): string {
    if (!this.file) return '';
    try {
      const content = this.file.content as string;
      if (content.startsWith('data:')) {
        const base64 = content.split(',')[1] || '';
        const decoded = atob(base64);
        return decoded;
      }
      return content;
    } catch {
      return '';
    }
  }

  async onIframeLoad(event: Event) {
    try {
      const iframe = event.target as HTMLIFrameElement;
      if (!iframe || !iframe.contentWindow) {
        return;
      }
      // Attempt cross-origin safe operations; will no-op if blocked
      const win = iframe.contentWindow as Window;
      const mod = await import('../../shared/collabora-helper');
      await mod.tryCloseWelcomeOverlay(win).catch(() => {});
      await mod.waitSpreadsheetReadyAndFocusA1(win).catch(() => {});
    } catch {
      // ignore cross-origin or other errors
    }
  }

  goBack() {
    this.router.navigate(['/documents/files']);
  }

  ngOnDestroy(): void {
    if (this.syncTimer) {
      clearInterval(this.syncTimer);
      this.syncTimer = null;
    }
  }

  private startWopiSync(): void {
    if (!this.file) return;
    const wopiId = this.base64UrlEncode(this.file.name);
    const checkInfoUrl = `${environment.apiUrl}/wopi/files/${wopiId}`;
    const contentsUrl = `${environment.apiUrl}/wopi/files/${wopiId}/contents`;

    const tick = async () => {
      try {
        const info: any = await this.http.get(checkInfoUrl, { responseType: 'json' as any }).toPromise();
        const currentVersion = (info && (info.Version || info.LastModifiedTime)) ? String(info.Version || info.LastModifiedTime) : null;
        if (!currentVersion) return;
        if (this.lastServerVersion && this.lastServerVersion === currentVersion) {
          return; // no change
        }
        this.lastServerVersion = currentVersion;
        // Fetch latest bytes and update local storage
        const arrayBuffer = await this.http.get(contentsUrl, { responseType: 'arraybuffer' }).toPromise();
        const mime = this.file?.mimeType || 'application/octet-stream';
        await this.storage.updateFileBinary(this.file!.id, arrayBuffer as ArrayBuffer, mime, info?.LastModifiedTime);
      } catch {
        // ignore transient errors
      }
    };

    // Initial sync immediately, then poll
    tick();
    this.syncTimer = setInterval(tick, 3000);
  }

  private base64UrlEncode(input: string): string {
    const base64 = btoa(unescape(encodeURIComponent(input)));
    return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  }
}


