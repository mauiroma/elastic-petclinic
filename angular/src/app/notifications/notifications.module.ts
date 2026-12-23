import {NgModule} from '@angular/core';
import {CommonModule} from '@angular/common';
import {FormsModule} from '@angular/forms';
import {NotificationListComponent} from './notification-list/notification-list.component';
import {NotificationService} from './notification.service';
import {NotificationsRoutingModule} from './notifications-routing.module';

@NgModule({
  imports: [CommonModule, FormsModule, NotificationsRoutingModule],
  declarations: [NotificationListComponent],
  providers: [NotificationService]
})
export class NotificationsModule {
}
